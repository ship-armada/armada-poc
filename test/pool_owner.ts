// ABOUTME: Tests the pool-ownership helpers shared by the pool deploy, the vkey scripts and verify:
// ABOUTME: treasury resolution, the off-local timelock precondition, owner routing and the ownership row.
import { expect } from "chai";
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { formatVKeyForSolidity, getVKey, TESTING_ARTIFACT_CONFIGS } from "../lib/artifacts";
import { requirePoolTimelock, resolvePoolTreasury, sendAsPoolOwner } from "../scripts/pool-owner";
import { poolOwnershipCheck } from "../scripts/verify-pool-ownership";

const poseidonBytecode = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "lib", "poseidon_bytecode.json"), "utf-8")
);

const ENV = "0x00000000000000000000000000000000000000E1";
const GOV = "0x00000000000000000000000000000000000000E2";
const DEPLOYER = "0x00000000000000000000000000000000000000E3";

describe("Pool ownership helpers", function () {
  describe("resolvePoolTreasury", function () {
    // WHY: the env override must win, so an operator can point a testnet pool at a chosen treasury.
    it("prefers the TREASURY_ADDRESS override", function () {
      expect(resolvePoolTreasury({ envTreasury: ENV, govTreasury: GOV, deployer: DEPLOYER, local: false }))
        .to.deep.equal({ address: ENV, source: "TREASURY_ADDRESS" });
    });

    // WHY: without an override the pool's immutable treasury is the governance treasury.
    it("falls back to the governance treasury", function () {
      expect(resolvePoolTreasury({ govTreasury: GOV, deployer: DEPLOYER, local: false }))
        .to.deep.equal({ address: GOV, source: "ArmadaTreasuryGov" });
    });

    // WHY: a local pool without governance may use the deployer; deploy and verify must agree on it.
    it("uses the deployer only on local", function () {
      expect(resolvePoolTreasury({ deployer: DEPLOYER, local: true }))
        .to.deep.equal({ address: DEPLOYER, source: "deployer" });
    });

    // WHY: the treasury is immutable after initialize, so a remote deploy with no treasury must stop.
    it("throws off-local without a treasury", function () {
      expect(() => resolvePoolTreasury({ deployer: DEPLOYER, local: false })).to.throw(/No treasury address/);
    });
  });

  describe("requirePoolTimelock", function () {
    // WHY: off-local the timelock must own the pool. The deploy checks this before its first
    // transaction, so a missing governance deploy fails fast instead of after the pool is built.
    it("throws off-local without a timelock", function () {
      expect(() => requirePoolTimelock(undefined, false)).to.throw(/No governance timelock found/);
    });

    // WHY: a local pool may stay with the deployer, and any run with a timelock proceeds.
    it("passes on local without a timelock, and with a timelock anywhere", function () {
      expect(() => requirePoolTimelock(undefined, true)).to.not.throw();
      expect(() => requirePoolTimelock(GOV, false)).to.not.throw();
    });
  });

  describe("on a deployed pool", function () {
    const SHAPE = TESTING_ARTIFACT_CONFIGS[0];

    async function fixture() {
      const [deployer, other] = await ethers.getSigners();
      const deployLib = async (bytecode: string) =>
        (await (await deployer.sendTransaction({ data: bytecode })).wait())!.contractAddress!;
      const poseidonT3 = await deployLib(poseidonBytecode.PoseidonT3.bytecode);
      const poseidonT4 = await deployLib(poseidonBytecode.PoseidonT4.bytecode);
      const deploy = async (name: string, libraries: Record<string, string> = {}) => {
        const c = await (await ethers.getContractFactory(name, { libraries })).deploy();
        await c.waitForDeployment();
        return c.getAddress();
      };
      const usdc = await (await ethers.getContractFactory("MockUSDCV2")).deploy("Mock USDC", "USDC");
      const pool: any = await (await ethers.getContractFactory("PrivacyPool")).deploy();
      await pool.waitForDeployment();
      await pool.initialize(await deploy("ShieldModule", { PoseidonT4: poseidonT4 }),
        await deploy("TransactModule", { PoseidonT4: poseidonT4 }),
        await deploy("MerkleModule", { PoseidonT3: poseidonT3 }), await deploy("VerifierModule"),
        await usdc.getAddress(), deployer.address, deployer.address);
      const timelock: any = await (await ethers.getContractFactory("TimelockController"))
        .deploy(0, [deployer.address], [deployer.address], ethers.ZeroAddress);
      await timelock.waitForDeployment();
      const poolAddress = await pool.getAddress();
      const timelockAddress = await timelock.getAddress();
      const asTimelock = async (target: string, calldata: string, description: string) => {
        const salt = ethers.id(description);
        await (await timelock.schedule(target, 0, calldata, ethers.ZeroHash, salt, 0)).wait();
        await (await timelock.execute(target, 0, calldata, ethers.ZeroHash, salt)).wait();
      };
      const handToTimelock = async () => {
        await (await pool.transferOwnership(timelockAddress)).wait();
        await asTimelock(poolAddress, pool.interface.encodeFunctionData("acceptOwnership"), "accept");
      };
      const setKeyCalldata = pool.interface.encodeFunctionData("setVerificationKey", [SHAPE.nullifiers,
        SHAPE.commitments, formatVKeyForSolidity(getVKey(SHAPE.nullifiers, SHAPE.commitments),
          SHAPE.nullifiers, SHAPE.commitments)]);
      const keySet = async () =>
        (await pool.getVerificationKey(SHAPE.nullifiers, SHAPE.commitments)).alpha1.x !== 0n;
      return { deployer, other, pool, poolAddress, timelock, timelockAddress, asTimelock, handToTimelock,
        setKeyCalldata, keySet };
    }

    describe("sendAsPoolOwner", function () {
      // WHY: before the handoff (or on a local pool with no governance) the deployer owns the pool
      // and the call goes straight from the signer.
      it("sends directly when the signer owns the pool", async function () {
        const f = await fixture();
        const viaTimelock: string[] = [];
        await sendAsPoolOwner(f.poolAddress, f.setKeyCalldata, "setVerificationKey",
          { timelock: f.timelockAddress, asTimelock: async (_t, _c, d) => { viaTimelock.push(d); } });
        expect(await f.keySet()).to.equal(true);
        expect(viaTimelock).to.deep.equal([]);
      });

      // WHY: once the deploy hands the pool to the timelock, owner-only calls from the deployer
      // revert, so the vkey scripts must route them through the timelock.
      it("routes through the timelock when the timelock owns the pool", async function () {
        const f = await fixture();
        await f.handToTimelock();
        await sendAsPoolOwner(f.poolAddress, f.setKeyCalldata, "setVerificationKey",
          { timelock: f.timelockAddress, asTimelock: f.asTimelock });
        expect(await f.keySet()).to.equal(true);
      });

      // WHY: neither the signer nor the known timelock owns the pool, so no route can succeed; the
      // error must name the owner instead of surfacing a bare "Only owner" revert.
      it("throws naming the owner when nobody it can act for owns the pool", async function () {
        const f = await fixture();
        await f.handToTimelock();
        await expect(sendAsPoolOwner(f.poolAddress, f.setKeyCalldata, "setVerificationKey",
          { timelock: undefined, asTimelock: f.asTimelock }))
          .to.be.rejectedWith(new RegExp(`owned by ${f.timelockAddress}`, "i"));
      });
    });

    describe("poolOwnershipCheck", function () {
      // WHY: the end state of a hardened deploy: the timelock owns the pool and the deployer
      // can no longer act for the timelock.
      it("passes when the timelock owns the pool and the deployer holds no timelock role", async function () {
        const f = await fixture();
        await f.handToTimelock();
        await (await f.timelock.renounceRole(await f.timelock.PROPOSER_ROLE(), f.deployer.address)).wait();
        await (await f.timelock.renounceRole(await f.timelock.EXECUTOR_ROLE(), f.deployer.address)).wait();
        const check = await poolOwnershipCheck(f.poolAddress, f.timelockAddress, f.deployer.address);
        expect(check.status).to.equal("PASS");
      });

      // WHY: on a testnet the deployer keeps PROPOSER_ROLE + EXECUTOR_ROLE, so it can still run
      // any owner action after the delay. The handoff is complete in name only, and the row must
      // say so rather than PASS.
      it("warns when the deployer can still act for the owning timelock", async function () {
        const f = await fixture();
        await f.handToTimelock();
        const check = await poolOwnershipCheck(f.poolAddress, f.timelockAddress, f.deployer.address);
        expect(check.status).to.equal("WARN");
        expect(check.detail).to.match(/PROPOSER_ROLE/).and.to.match(/EXECUTOR_ROLE/);
      });

      // WHY: an executor role granted to address(0) lets anyone execute, so a deployer that only
      // proposes can still push owner actions through; the row must not PASS on that.
      it("warns when the deployer proposes and the executor role is open", async function () {
        const f = await fixture();
        await f.handToTimelock();
        const executorRole = await f.timelock.EXECUTOR_ROLE();
        await f.asTimelock(f.timelockAddress,
          f.timelock.interface.encodeFunctionData("grantRole", [executorRole, ethers.ZeroAddress]), "open executor");
        await (await f.timelock.renounceRole(executorRole, f.deployer.address)).wait();
        const check = await poolOwnershipCheck(f.poolAddress, f.timelockAddress, f.deployer.address);
        expect(check.status).to.equal("WARN");
      });

      // WHY: a pending handoff waits on governance's acceptOwnership(); not a failure yet.
      it("warns while the handoff is pending", async function () {
        const f = await fixture();
        await (await f.pool.transferOwnership(f.timelockAddress)).wait();
        const check = await poolOwnershipCheck(f.poolAddress, f.timelockAddress, f.deployer.address);
        expect(check.status).to.equal("WARN");
        expect(check.detail).to.match(/acceptOwnership/);
      });

      // WHY: any other owner is an EOA (or stranger) holding custody-level powers.
      it("fails when the pool is owned by someone other than the timelock", async function () {
        const f = await fixture();
        const check = await poolOwnershipCheck(f.poolAddress, f.timelockAddress, f.deployer.address);
        expect(check.status).to.equal("FAIL");
      });
    });
  });
});
