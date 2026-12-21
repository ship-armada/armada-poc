// ABOUTME: Tests the proof-enforcement row of verify_deployment against real pool deployments.
// ABOUTME: A pool whose verify() accepts an all-zero proof (the test-only bypass) must fail the check.
import { expect } from "chai";
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { loadVerificationKeys, TESTING_ARTIFACT_CONFIGS } from "../lib/artifacts";
import { proofEnforcementCheck } from "../scripts/verify-proof-check";

const poseidonBytecode = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "lib", "poseidon_bytecode.json"), "utf-8")
);

describe("proofEnforcementCheck", function () {
  const SHAPE = TESTING_ARTIFACT_CONFIGS[0];

  /** Deploys and initializes a pool (`PrivacyPool` or the test-only `PrivacyPoolProofBypass`). */
  async function deployPool(contractName: "PrivacyPool" | "PrivacyPoolProofBypass", withKey: boolean) {
    const [deployer] = await ethers.getSigners();
    const deployLib = async (bytecode: string) =>
      (await (await deployer.sendTransaction({ data: bytecode })).wait())!.contractAddress!;
    const poseidonT3 = await deployLib(poseidonBytecode.PoseidonT3.bytecode);
    const poseidonT4 = await deployLib(poseidonBytecode.PoseidonT4.bytecode);
    const deploy = async (name: string, libraries: Record<string, string> = {}) => {
      const c = await (await ethers.getContractFactory(name, { libraries })).deploy();
      await c.waitForDeployment();
      return c.getAddress();
    };
    const merkle = await deploy("MerkleModule", { PoseidonT3: poseidonT3 });
    const verifier = await deploy("VerifierModule");
    const shield = await deploy("ShieldModule", { PoseidonT4: poseidonT4 });
    const transact = await deploy("TransactModule", { PoseidonT4: poseidonT4 });
    const usdc = await (await ethers.getContractFactory("MockUSDCV2")).deploy("Mock USDC", "USDC");

    const pool: any = await (await ethers.getContractFactory(contractName)).deploy();
    await pool.waitForDeployment();
    await pool.initialize(shield, transact, merkle, verifier, await usdc.getAddress(),
      deployer.address, deployer.address);
    if (withKey) await loadVerificationKeys(pool, [SHAPE], false);
    return pool;
  }

  // WHY: the production pool has no verification bypass (#633), so an all-zero proof must fail
  // the pairing check and verify() must return false. This is the state every deploy should be in.
  it("passes when verify() rejects an all-zero proof", async function () {
    const pool = await deployPool("PrivacyPool", true);
    const check = await proofEnforcementCheck(await pool.getAddress(), SHAPE.nullifiers, SHAPE.commitments);
    expect(check.status).to.equal("PASS");
  });

  // WHY: PrivacyPoolProofBypass is a test-only harness whose owner can make verify() accept any
  // proof. If it were ever deployed by mistake, every withdrawal could be forged, so the
  // post-deploy verification must fail loudly rather than read a flag the contract may not have.
  it("fails when verify() accepts an all-zero proof (test-only bypass deployed)", async function () {
    const pool = await deployPool("PrivacyPoolProofBypass", true);
    await pool.setSkipProofVerification(true);
    const check = await proofEnforcementCheck(await pool.getAddress(), SHAPE.nullifiers, SHAPE.commitments);
    expect(check.status).to.equal("FAIL");
    expect(check.detail).to.contain("proofs are not enforced");
  });

  // WHY: without a key for the probed shape, verify() reverts before the pairing check, so
  // enforcement was not actually tested. That must not be reported as a pass.
  it("fails when the probed shape has no verification key", async function () {
    const pool = await deployPool("PrivacyPool", false);
    const check = await proofEnforcementCheck(await pool.getAddress(), SHAPE.nullifiers, SHAPE.commitments);
    expect(check.status).to.equal("FAIL");
    expect(check.detail).to.contain("Verification key not set");
  });
});
