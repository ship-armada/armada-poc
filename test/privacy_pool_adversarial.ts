// ABOUTME: Adversarial Hardhat tests for the single-chain privacy pool: access control, init guards,
// ABOUTME: double-spend, shield/unshield validation, fee exemption, blocklist, reentrancy, Merkle edges.
/**
 * Privacy Pool Adversarial Tests
 *
 * Security testing for the modular privacy pool architecture:
 * - Access control enforcement on all admin functions
 * - Double-initialization prevention
 * - Double-spend / nullifier reuse prevention
 * - Shield input validation (value, npk, token blocklist)
 * - Unshield input validation (unshield-to-pool guard, ciphertext length)
 * - Privileged shield caller fee exemption
 * - Merkle tree edge cases (rollover, root history)
 */

import { expect } from "chai";
import { ethers } from "hardhat";
import { Contract, Signer } from "ethers";
import * as fs from "fs";
import * as path from "path";
// @ts-ignore
import { buildPoseidon } from "circomlibjs";

const poseidonBytecode = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "lib", "poseidon_bytecode.json"), "utf-8")
);

import {
  loadVerificationKeys,
  TESTING_ARTIFACT_CONFIGS,
} from "../lib/artifacts";

const SNARK_SCALAR_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

describe("Privacy Pool Adversarial", function () {
  let usdc: Contract;
  let privacyPool: Contract;
  let merkleModule: Contract;
  let verifierModule: Contract;
  let shieldModule: Contract;
  let transactModule: Contract;

  let deployer: Signer;
  let alice: Signer;
  let attacker: Signer;

  let deployerAddress: string;
  let aliceAddress: string;
  let attackerAddress: string;
  let privacyPoolAddress: string;

  // Governance adapter registry driving fee-exempt shield privilege (#370). Deployer acts as the
  // registry timelock in this harness so tests can authorize/deauthorize adapters directly.
  let adapterRegistry: Contract;

  let poseidon: any;
  let F: any;

  before(async function () {
    [deployer, alice, attacker] = await ethers.getSigners();
    deployerAddress = await deployer.getAddress();
    aliceAddress = await alice.getAddress();
    attackerAddress = await attacker.getAddress();

    poseidon = await buildPoseidon();
    F = poseidon.F;

    // ──── Deploy USDC ────
    const MockUSDCV2 = await ethers.getContractFactory("MockUSDCV2");
    usdc = await MockUSDCV2.deploy("Mock USDC", "USDC");

    // Deploy Poseidon libraries
    const poseidonT3Tx = await deployer.sendTransaction({ data: poseidonBytecode.PoseidonT3.bytecode });
    const poseidonT3Address = (await poseidonT3Tx.wait())!.contractAddress!;
    const poseidonT4Tx = await deployer.sendTransaction({ data: poseidonBytecode.PoseidonT4.bytecode });
    const poseidonT4Address = (await poseidonT4Tx.wait())!.contractAddress!;

    // Deploy modules
    merkleModule = await (await ethers.getContractFactory("MerkleModule", { libraries: { PoseidonT3: poseidonT3Address } })).deploy();
    verifierModule = await (await ethers.getContractFactory("VerifierModule")).deploy();
    shieldModule = await (await ethers.getContractFactory("ShieldModule", { libraries: { PoseidonT4: poseidonT4Address } })).deploy();
    transactModule = await (await ethers.getContractFactory("TransactModule", { libraries: { PoseidonT4: poseidonT4Address } })).deploy();

    // Deploy PrivacyPool router
    // Test-only pool whose proof verification can be switched off (no proofs are generated here).
    const PrivacyPool = await ethers.getContractFactory("PrivacyPoolProofBypass");
    privacyPool = await PrivacyPool.deploy();
    privacyPoolAddress = await privacyPool.getAddress();

    await privacyPool.initialize(
      await shieldModule.getAddress(),
      await transactModule.getAddress(),
      await merkleModule.getAddress(),
      await verifierModule.getAddress(),
      await usdc.getAddress(),
      deployerAddress,
      deployerAddress
    );

    // Load verification keys and skip proof verification for transact tests (test-only pool)
    await loadVerificationKeys(privacyPool, TESTING_ARTIFACT_CONFIGS, false);
    await privacyPool.setSkipProofVerification(true);
    await privacyPool.setShieldFee(50); // 0.50%

    // Point the pool at a real AdapterRegistry (set-once) so shield-fee exemption is derived from
    // governance state, not an owner flag (#370). Deployer stands in for the registry's timelock.
    const AdapterRegistry = await ethers.getContractFactory("AdapterRegistry");
    adapterRegistry = await AdapterRegistry.deploy(deployerAddress);
    await adapterRegistry.waitForDeployment();
    await privacyPool.setAdapterRegistry(await adapterRegistry.getAddress());
  });

  // ═══════════════════════════════════════════════════════════════════
  // Helper functions
  // ═══════════════════════════════════════════════════════════════════

  function validNpk(): string {
    const raw = BigInt(ethers.keccak256(ethers.toUtf8Bytes("test-npk")));
    return ethers.zeroPadValue(ethers.toBeHex(raw % SNARK_SCALAR_FIELD), 32);
  }

  function makeShieldRequest(token: string, amount: bigint, npk?: string) {
    return {
      preimage: {
        npk: npk ?? validNpk(),
        token: { tokenType: 0, tokenAddress: token, tokenSubID: 0 },
        value: amount,
      },
      ciphertext: {
        encryptedBundle: [
          ethers.keccak256(ethers.toUtf8Bytes("enc1")),
          ethers.keccak256(ethers.toUtf8Bytes("enc2")),
          ethers.keccak256(ethers.toUtf8Bytes("enc3")),
        ],
        shieldKey: ethers.keccak256(ethers.toUtf8Bytes("key")),
      },
    };
  }

  function makeTransaction(opts: {
    merkleRoot: string;
    nullifiers: string[];
    commitments: string[];
    unshield?: number;
    unshieldPreimage?: any;
    ciphertextCount?: number;
  }) {
    const unshieldType = opts.unshield ?? 0;
    const ciphertextCount = opts.ciphertextCount ??
      (unshieldType !== 0 ? opts.commitments.length - 1 : opts.commitments.length);

    const ciphertext = Array.from({ length: ciphertextCount }, () => ({
      ciphertext: [ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroHash],
      blindedSenderViewingKey: ethers.ZeroHash,
      blindedReceiverViewingKey: ethers.ZeroHash,
      annotationData: "0x",
      memo: "0x",
    }));

    return {
      proof: { a: { x: 0, y: 0 }, b: { x: [0, 0], y: [0, 0] }, c: { x: 0, y: 0 } },
      merkleRoot: opts.merkleRoot,
      nullifiers: opts.nullifiers,
      commitments: opts.commitments,
      boundParams: {
        treeNumber: 0,
        minGasPrice: 0,
        unshield: unshieldType,
        chainID: 31337,
        adaptContract: ethers.ZeroAddress,
        adaptParams: ethers.ZeroHash,
        commitmentCiphertext: ciphertext,
      },
      unshieldPreimage: opts.unshieldPreimage ?? {
        npk: ethers.ZeroHash,
        token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0 },
        value: 0,
      },
    };
  }

  function computeCommitmentHash(npkBigInt: bigint, tokenId: bigint, value: bigint): string {
    const hash = poseidon([F.e(npkBigInt), F.e(tokenId), F.e(value)]);
    return ethers.zeroPadValue(ethers.toBeHex(BigInt(F.toString(hash))), 32);
  }

  async function shieldAndGetRoot(amount: bigint): Promise<string> {
    const usdcAddr = await usdc.getAddress();
    await usdc.mint(aliceAddress, amount);
    await usdc.connect(alice).approve(privacyPoolAddress, amount);
    await privacyPool.connect(alice).shield([makeShieldRequest(usdcAddr, amount)], ethers.ZeroAddress);
    return await privacyPool.merkleRoot();
  }

  // ═══════════════════════════════════════════════════════════════════
  // ACCESS CONTROL
  // ═══════════════════════════════════════════════════════════════════

  describe("Access Control", function () {
    it("non-owner cannot call setShieldFee", async function () {
      await expect(
        privacyPool.connect(attacker).setShieldFee(100)
      ).to.be.revertedWith("PrivacyPool: Only owner");
    });

    it("non-owner cannot call setVerificationKey", async function () {
      const fakeKey = {
        artifactsIPFSHash: "",
        alpha1: { x: 1, y: 2 },
        beta2: { x: [1, 2], y: [3, 4] },
        gamma2: { x: [1, 2], y: [3, 4] },
        delta2: { x: [1, 2], y: [3, 4] },
        ic: [],
      };
      await expect(
        privacyPool.connect(attacker).setVerificationKey(1, 2, fakeKey)
      ).to.be.revertedWith("PrivacyPool: Only owner");
    });

    it("insertLeaves rejects external callers", async function () {
      await expect(
        privacyPool.connect(attacker).insertLeaves([ethers.keccak256("0x01")])
      ).to.be.revertedWith("Only self");
    });

    it("double-initialize reverts on PrivacyPool", async function () {
      await expect(
        privacyPool.initialize(
          ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress,
          ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress
        )
      ).to.be.revertedWith("PrivacyPool: Already initialized");
    });

    it("initialize rejects zero treasury address", async function () {
      const freshPool = await (await ethers.getContractFactory("PrivacyPool")).deploy();
      await expect(
        freshPool.initialize(
          await shieldModule.getAddress(),
          await transactModule.getAddress(),
          await merkleModule.getAddress(),
          await verifierModule.getAddress(),
          await usdc.getAddress(),
          deployerAddress,
          ethers.ZeroAddress
        )
      ).to.be.revertedWith("PrivacyPool: zero treasury");
    });

    // WHY: #368 — initialize() runs in a separate tx after deploy and sets owner/treasury/modules. It
    // must be callable ONLY by the deployer, or a front-runner could initialize a freshly-deployed pool
    // with attacker-controlled owner + malicious module addresses before the deployer's own init lands.
    it("initialize rejects a non-deployer (front-run) on PrivacyPool", async function () {
      const freshPool = await (await ethers.getContractFactory("PrivacyPool")).deploy();
      await expect(
        freshPool.connect(attacker).initialize(
          await shieldModule.getAddress(),
          await transactModule.getAddress(),
          await merkleModule.getAddress(),
          await verifierModule.getAddress(),
          await usdc.getAddress(),
          attackerAddress, // attacker tries to seize ownership
          attackerAddress
        )
      ).to.be.revertedWith("PrivacyPool: Only deployer");
    });

    it("non-owner cannot call setAdapterRegistry", async function () {
      // WHY: shield privilege now flows from the registry pointer; a non-owner must not be able
      //      to set it. The owner check is enforced ahead of the set-once guard (#370).
      await expect(
        privacyPool.connect(attacker).setAdapterRegistry(attackerAddress)
      ).to.be.revertedWith("PrivacyPool: Only owner");
    });

    it("setAdapterRegistry is set-once — a second owner call reverts", async function () {
      // WHY: set-once is the crux of the #370 fix — after the one-time link-step set, the owner has
      //      NO path to repoint the registry (which would otherwise re-open the timelock half-bypass).
      //      The shared pool already has the registry set in before(), so any further set must revert.
      await expect(
        privacyPool.setAdapterRegistry(attackerAddress)
      ).to.be.revertedWith("PrivacyPool: registry already set");
    });

    it("setAdapterRegistry rejects the zero address (on a fresh, unset pool)", async function () {
      // WHY: address(0) means "nobody privileged", so setting it would be a silent no-op that reads
      //      as configured — reject it. Needs a fresh pool since the shared one is already set.
      const freshPool = await (await ethers.getContractFactory("PrivacyPool")).deploy();
      await freshPool.initialize(
        await shieldModule.getAddress(),
        await transactModule.getAddress(),
        await merkleModule.getAddress(),
        await verifierModule.getAddress(),
        await usdc.getAddress(),
        deployerAddress,
        deployerAddress
      );
      await expect(
        freshPool.setAdapterRegistry(ethers.ZeroAddress)
      ).to.be.revertedWith("PrivacyPool: zero registry");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // PRIVILEGED SHIELD CALLERS (fee exemption)
  // ═══════════════════════════════════════════════════════════════════

  describe("Privileged Shield Callers", function () {
    // Deploy a fresh ShieldForwarder (a stand-in for a trusted caller like the yield adapter) and
    // shield `amount` through it, returning the treasury/pool balance deltas. A fresh forwarder per
    // test keeps registry state isolated. The 50 bps fee configured in before() makes exemption
    // observable — with a zero fee, privileged and non-privileged paths would be indistinguishable.
    async function shieldThroughForwarder(amount: bigint): Promise<{ forwarderAddr: string; treasuryDelta: bigint; poolDelta: bigint }> {
      const ShieldForwarder = await ethers.getContractFactory("ShieldForwarder");
      const forwarder = await ShieldForwarder.deploy(privacyPoolAddress);
      const forwarderAddr = await forwarder.getAddress();
      const usdcAddr = await usdc.getAddress();
      await usdc.mint(forwarderAddr, amount);

      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);
      await forwarder.approveAndShield(usdcAddr, amount, [makeShieldRequest(usdcAddr, amount)]);
      return {
        forwarderAddr,
        treasuryDelta: (await usdc.balanceOf(deployerAddress)) - treasuryBefore,
        poolDelta: (await usdc.balanceOf(privacyPoolAddress)) - poolBefore,
      };
    }

    it("registry-authorized caller bypasses shield fee (#370)", async function () {
      // WHY: an adapter authorized in the timelock-governed registry is the trusted yield path and
      //      shields fee-free. Privilege is derived from the registry, not an owner-set flag.
      const ShieldForwarder = await ethers.getContractFactory("ShieldForwarder");
      const forwarder = await ShieldForwarder.deploy(privacyPoolAddress);
      const forwarderAddr = await forwarder.getAddress();
      await adapterRegistry.authorizeAdapter(forwarderAddr);

      const amount = ethers.parseUnits("100", 6);
      const usdcAddr = await usdc.getAddress();
      await usdc.mint(forwarderAddr, amount);
      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);
      await forwarder.approveAndShield(usdcAddr, amount, [makeShieldRequest(usdcAddr, amount)]);

      expect((await usdc.balanceOf(deployerAddress)) - treasuryBefore).to.equal(0n);
      expect((await usdc.balanceOf(privacyPoolAddress)) - poolBefore).to.equal(amount);
    });

    it("withdraw-only adapter still bypasses shield fee (#370)", async function () {
      // WHY: during wind-down (deauthorized → withdraw-only) the adapter still re-shields user exit
      //      proceeds; taxing those would eat into user funds. Gate is authorized OR withdraw-only,
      //      matching ArmadaYieldAdapter's own lifecycle. Deauthorize transitions to withdraw-only.
      const ShieldForwarder = await ethers.getContractFactory("ShieldForwarder");
      const forwarder = await ShieldForwarder.deploy(privacyPoolAddress);
      const forwarderAddr = await forwarder.getAddress();
      await adapterRegistry.authorizeAdapter(forwarderAddr);
      await adapterRegistry.deauthorizeAdapter(forwarderAddr); // → withdraw-only
      expect(await adapterRegistry.withdrawOnlyAdapters(forwarderAddr)).to.equal(true);

      const amount = ethers.parseUnits("100", 6);
      const usdcAddr = await usdc.getAddress();
      await usdc.mint(forwarderAddr, amount);
      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);
      await forwarder.approveAndShield(usdcAddr, amount, [makeShieldRequest(usdcAddr, amount)]);

      expect((await usdc.balanceOf(deployerAddress)) - treasuryBefore).to.equal(0n);
      expect((await usdc.balanceOf(privacyPoolAddress)) - poolBefore).to.equal(amount);
    });

    it("fully-deauthorized adapter pays shield fee (#370)", async function () {
      // WHY: fullDeauthorize removes all privilege — the ex-adapter now pays fees like anyone else.
      //      This is the revoke path that the old owner-set flag failed to clear (the core defect).
      const ShieldForwarder = await ethers.getContractFactory("ShieldForwarder");
      const forwarder = await ShieldForwarder.deploy(privacyPoolAddress);
      const forwarderAddr = await forwarder.getAddress();
      await adapterRegistry.authorizeAdapter(forwarderAddr);
      await adapterRegistry.deauthorizeAdapter(forwarderAddr);
      await adapterRegistry.fullDeauthorizeAdapter(forwarderAddr); // → no access

      const amount = ethers.parseUnits("100", 6);
      const usdcAddr = await usdc.getAddress();
      await usdc.mint(forwarderAddr, amount);
      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);
      await forwarder.approveAndShield(usdcAddr, amount, [makeShieldRequest(usdcAddr, amount)]);

      const expectedFee = amount * 50n / 10000n;
      expect((await usdc.balanceOf(deployerAddress)) - treasuryBefore).to.equal(expectedFee);
      expect((await usdc.balanceOf(privacyPoolAddress)) - poolBefore).to.equal(amount - expectedFee);
    });

    it("caller not in the registry pays shield fee (#370)", async function () {
      // WHY: the fail-closed default — an address the registry has never authorized is not privileged
      //      and pays the standard fee, even though the pool has a registry configured.
      const amount = ethers.parseUnits("100", 6);
      const { treasuryDelta, poolDelta } = await shieldThroughForwarder(amount);
      const expectedFee = amount * 50n / 10000n;
      expect(treasuryDelta).to.equal(expectedFee);
      expect(poolDelta).to.equal(amount - expectedFee);
    });

    it("non-privileged caller pays shield fee", async function () {
      const amount = ethers.parseUnits("100", 6);
      await usdc.mint(aliceAddress, amount);
      await usdc.connect(alice).approve(privacyPoolAddress, amount);

      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);

      const usdcAddr = await usdc.getAddress();
      await privacyPool.connect(alice).shield([makeShieldRequest(usdcAddr, amount)], ethers.ZeroAddress);

      const treasuryAfter = await usdc.balanceOf(deployerAddress);
      const poolAfter = await usdc.balanceOf(privacyPoolAddress);

      const expectedFee = amount * 50n / 10000n;
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);
      expect(poolAfter - poolBefore).to.equal(amount - expectedFee);
    });

    it("unshield is always free — no fee transferred to treasury, full amount to recipient", async function () {
      // WHY: Per FEE_STRUCTURE.md, unshield is free. There is no setter to raise the
      //      unshield fee any more — pin that an ordinary (non-privileged) recipient
      //      receives the full preimage value and the treasury sees zero inflow on the
      //      unshield path. If a future change reintroduces an unshield fee, this fails.
      const amount = ethers.parseUnits("100", 6);
      const root = await shieldAndGetRoot(amount);
      const usdcAddr = await usdc.getAddress();

      // Plain EOA recipient — explicitly NOT a privileged shield caller.
      const recipientAddr = await alice.getAddress();
      const npkBigInt = BigInt(recipientAddr);
      const tokenId = BigInt(usdcAddr);
      const unshieldAmount = ethers.parseUnits("50", 6);
      const commitHash = computeCommitmentHash(npkBigInt, tokenId, unshieldAmount);
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("free-unshield-null"));

      const tx = makeTransaction({
        merkleRoot: root,
        nullifiers: [nullifier],
        commitments: [commitHash],
        unshield: 1,
        unshieldPreimage: {
          npk: ethers.zeroPadValue(recipientAddr, 32),
          token: { tokenType: 0, tokenAddress: usdcAddr, tokenSubID: 0 },
          value: unshieldAmount,
        },
      });

      const treasuryBefore = await usdc.balanceOf(deployerAddress);
      const recipientBefore = await usdc.balanceOf(recipientAddr);

      await privacyPool.transact([tx]);

      expect((await usdc.balanceOf(deployerAddress)) - treasuryBefore).to.equal(0n);
      expect((await usdc.balanceOf(recipientAddr)) - recipientBefore).to.equal(unshieldAmount);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // NULLIFIER & DOUBLE-SPEND
  // ═══════════════════════════════════════════════════════════════════

  describe("Nullifier & Double-Spend Prevention", function () {
    it("same nullifier in single batch reverts", async function () {
      const root = await shieldAndGetRoot(ethers.parseUnits("100", 6));
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("dup-nullifier-batch"));
      const commitment = ethers.keccak256(ethers.toUtf8Bytes("commitment-1"));

      const tx = makeTransaction({
        merkleRoot: root,
        nullifiers: [nullifier, nullifier], // duplicate
        commitments: [commitment, commitment],
      });

      await expect(privacyPool.transact([tx])).to.be.revertedWith(
        "TransactModule: Note already spent"
      );
    });

    it("same nullifier across two transact() calls — second reverts", async function () {
      const root = await shieldAndGetRoot(ethers.parseUnits("100", 6));
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("dup-nullifier-cross-tx"));
      const commitment1 = ethers.keccak256(ethers.toUtf8Bytes("commitment-2a"));
      const commitment2 = ethers.keccak256(ethers.toUtf8Bytes("commitment-2b"));

      const tx1 = makeTransaction({ merkleRoot: root, nullifiers: [nullifier], commitments: [commitment1] });
      await privacyPool.transact([tx1]);

      const newRoot = await privacyPool.merkleRoot();
      const tx2 = makeTransaction({ merkleRoot: newRoot, nullifiers: [nullifier], commitments: [commitment2] });
      await expect(privacyPool.transact([tx2])).to.be.revertedWith(
        "TransactModule: Note already spent"
      );
    });

    it("invalid merkle root reverts", async function () {
      const fakeRoot = ethers.keccak256(ethers.toUtf8Bytes("fake-root"));
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("nullifier-bad-root"));
      const commitment = ethers.keccak256(ethers.toUtf8Bytes("commitment-bad-root"));

      const tx = makeTransaction({ merkleRoot: fakeRoot, nullifiers: [nullifier], commitments: [commitment] });
      await expect(privacyPool.transact([tx])).to.be.revertedWith(
        "TransactModule: Invalid Merkle Root"
      );
    });

    // WHY: #364 — an unshield whose recipient npk is the pool itself would send USDC pool->pool:
    // the note is destroyed while the tokens stay in the pool with no note backing them, stranding
    // the value. The _transferTokenOut guard reverts it, and the whole tx rolls back so the
    // nullifier is not consumed and the note stays spendable.
    it("#364: local unshield to the pool address reverts (no pool->pool strand)", async function () {
      const usdcAddr = await usdc.getAddress();
      const root = await shieldAndGetRoot(ethers.parseUnits("100", 6));
      const amount = ethers.parseUnits("25", 6);
      const poolNpk = ethers.zeroPadValue(privacyPoolAddress, 32);
      const commitHash = computeCommitmentHash(BigInt(privacyPoolAddress), BigInt(usdcAddr), BigInt(amount));
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("unshield-to-pool-null"));
      const toPoolTx = makeTransaction({
        merkleRoot: root,
        nullifiers: [nullifier],
        commitments: [commitHash],
        unshield: 1,
        unshieldPreimage: { npk: poolNpk, token: { tokenType: 0, tokenAddress: usdcAddr, tokenSubID: 0 }, value: amount },
      });
      await expect(
        privacyPool.connect(attacker).transact([toPoolTx])
      ).to.be.revertedWith("TransactModule: unshield to pool");
      expect(await privacyPool.nullifiers(0, nullifier)).to.be.false;
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // SHIELD VALIDATION
  // ═══════════════════════════════════════════════════════════════════

  describe("Shield Validation", function () {
    it("shield with value=0 reverts", async function () {
      const usdcAddr = await usdc.getAddress();
      const req = makeShieldRequest(usdcAddr, 0n);

      await expect(
        privacyPool.connect(alice).shield([req], ethers.ZeroAddress)
      ).to.be.revertedWith("ShieldModule: Invalid value");
    });

    it("shield with npk >= SNARK_SCALAR_FIELD reverts", async function () {
      const usdcAddr = await usdc.getAddress();
      const amount = ethers.parseUnits("10", 6);
      await usdc.mint(aliceAddress, amount);
      await usdc.connect(alice).approve(privacyPoolAddress, amount);

      // npk exactly at SNARK_SCALAR_FIELD
      const invalidNpk = ethers.zeroPadValue(ethers.toBeHex(SNARK_SCALAR_FIELD), 32);
      const req = makeShieldRequest(usdcAddr, amount, invalidNpk);

      await expect(
        privacyPool.connect(alice).shield([req], ethers.ZeroAddress)
      ).to.be.revertedWith("ShieldModule: Invalid npk");
    });

    it("shield with npk = SNARK_SCALAR_FIELD + 1 reverts", async function () {
      const usdcAddr = await usdc.getAddress();
      const amount = ethers.parseUnits("10", 6);
      await usdc.mint(aliceAddress, amount);
      await usdc.connect(alice).approve(privacyPoolAddress, amount);

      const invalidNpk = ethers.zeroPadValue(ethers.toBeHex(SNARK_SCALAR_FIELD + 1n), 32);
      const req = makeShieldRequest(usdcAddr, amount, invalidNpk);

      await expect(
        privacyPool.connect(alice).shield([req], ethers.ZeroAddress)
      ).to.be.revertedWith("ShieldModule: Invalid npk");
    });

    // WHY: The cap is inclusive — exactly MAX_SHIELD_FEE_BPS (1000 = 10%) is the
    // highest fee governance can set and must be accepted.
    it("shield fee boundary: exactly 1000 bps (10%) accepted", async function () {
      await privacyPool.setShieldFee(1000);
      // Reset to normal after
      await privacyPool.setShieldFee(50);
    });

    // WHY: The shield fee is capped at MAX_SHIELD_FEE_BPS (1000 = 10%) so a single
    // owner/governance mis-proposal cannot brick shields by consuming all deposited
    // value. Just over the cap must revert.
    it("setShieldFee rejects fee > MAX_SHIELD_FEE_BPS (1000 bps)", async function () {
      await expect(
        privacyPool.setShieldFee(1001)
      ).to.be.revertedWith("PrivacyPool: Fee too high");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // MERKLE TREE EDGE CASES
  // ═══════════════════════════════════════════════════════════════════

  describe("Merkle Tree Edge Cases", function () {
    it("merkle root is in rootHistory after shield", async function () {
      const root = await shieldAndGetRoot(ethers.parseUnits("10", 6));
      const treeNum = await privacyPool.treeNumber();
      const isValid = await privacyPool.rootHistory(treeNum, root);
      expect(isValid).to.be.true;
    });

    it("initial root is in rootHistory (empty tree root)", async function () {
      // Deploy fresh pool to check initial root
      const FreshPool = await ethers.getContractFactory("PrivacyPool");
      const freshPool = await FreshPool.deploy();

      const MerkleMod = await ethers.getContractFactory("MerkleModule", {
        libraries: {
          PoseidonT3: (await deployer.sendTransaction({ data: poseidonBytecode.PoseidonT3.bytecode }).then(tx => tx.wait()))!.contractAddress!
        }
      });
      const freshMerkle = await MerkleMod.deploy();
      const freshVerifier = await (await ethers.getContractFactory("VerifierModule")).deploy();
      const freshShield = await (await ethers.getContractFactory("ShieldModule", {
        libraries: {
          PoseidonT4: (await deployer.sendTransaction({ data: poseidonBytecode.PoseidonT4.bytecode }).then(tx => tx.wait()))!.contractAddress!
        }
      })).deploy();
      const freshTransact = await (await ethers.getContractFactory("TransactModule", {
        libraries: {
          PoseidonT4: (await deployer.sendTransaction({ data: poseidonBytecode.PoseidonT4.bytecode }).then(tx => tx.wait()))!.contractAddress!
        }
      })).deploy();

      await freshPool.initialize(
        await freshShield.getAddress(), await freshTransact.getAddress(),
        await freshMerkle.getAddress(), await freshVerifier.getAddress(),
        await usdc.getAddress(), deployerAddress, deployerAddress
      );

      const initialRoot = await freshPool.merkleRoot();
      const isValid = await freshPool.rootHistory(0, initialRoot);
      expect(isValid).to.be.true;
      expect(initialRoot).to.not.equal(ethers.ZeroHash);
    });

    it("old root remains valid after new insertions", async function () {
      const root1 = await privacyPool.merkleRoot();
      await shieldAndGetRoot(ethers.parseUnits("5", 6));
      const root2 = await privacyPool.merkleRoot();

      expect(root1).to.not.equal(root2);
      // Both roots should be valid
      const treeNum = await privacyPool.treeNumber();
      expect(await privacyPool.rootHistory(treeNum, root1)).to.be.true;
      expect(await privacyPool.rootHistory(treeNum, root2)).to.be.true;
    });

    it("nextLeafIndex increments with each shield", async function () {
      const indexBefore = await privacyPool.nextLeafIndex();
      await shieldAndGetRoot(ethers.parseUnits("1", 6));
      const indexAfter = await privacyPool.nextLeafIndex();
      expect(indexAfter).to.equal(indexBefore + 1n);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // TRANSACTION VALIDATION
  // ═══════════════════════════════════════════════════════════════════

  describe("Transaction Validation", function () {
    it("transact with empty transactions array reverts", async function () {
      await expect(privacyPool.transact([])).to.be.revertedWith(
        "TransactModule: No transactions"
      );
    });

    it("transact with wrong chainID reverts", async function () {
      const root = await privacyPool.merkleRoot();
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("nullifier-wrong-chain"));
      const commitment = ethers.keccak256(ethers.toUtf8Bytes("commitment-wrong-chain"));

      const tx = {
        proof: { a: { x: 0, y: 0 }, b: { x: [0, 0], y: [0, 0] }, c: { x: 0, y: 0 } },
        merkleRoot: root,
        nullifiers: [nullifier],
        commitments: [commitment],
        boundParams: {
          treeNumber: 0,
          minGasPrice: 0,
          unshield: 0,
          chainID: 99999, // wrong chain
          adaptContract: ethers.ZeroAddress,
          adaptParams: ethers.ZeroHash,
          commitmentCiphertext: [{
            ciphertext: [ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroHash],
            blindedSenderViewingKey: ethers.ZeroHash,
            blindedReceiverViewingKey: ethers.ZeroHash,
            annotationData: "0x",
            memo: "0x",
          }],
        },
        unshieldPreimage: {
          npk: ethers.ZeroHash,
          token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0 },
          value: 0,
        },
      };

      await expect(privacyPool.transact([tx])).to.be.revertedWith(
        "TransactModule: ChainID mismatch"
      );
    });

    it("unshield with mismatched ciphertext length reverts", async function () {
      const root = await privacyPool.merkleRoot();
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("nullifier-bad-cipher-len"));
      const commitment = ethers.keccak256(ethers.toUtf8Bytes("commitment-bad-cipher-len"));

      // unshield = 1 (NORMAL), but ciphertext.length == 1 (should be 0 for 1 commitment)
      const tx = makeTransaction({
        merkleRoot: root,
        nullifiers: [nullifier],
        commitments: [commitment],
        unshield: 1,
        ciphertextCount: 1, // should be 0 (commitments.length - 1 for unshield)
        unshieldPreimage: {
          npk: ethers.zeroPadValue(privacyPoolAddress, 32),
          token: { tokenType: 0, tokenAddress: await usdc.getAddress(), tokenSubID: 0 },
          value: ethers.parseUnits("1", 6),
        },
      });

      await expect(privacyPool.transact([tx])).to.be.revertedWith(
        "TransactModule: Invalid Ciphertext Length"
      );
    });
  });


  // ═══════════════════════════════════════════════════════════════════
  // TOKEN BLOCKLIST (#369)
  // ═══════════════════════════════════════════════════════════════════

  describe("Token Blocklist (#369)", function () {
    let tokenX: Contract;
    let tokenXAddr: string;

    beforeEach(async function () {
      // A second, standard ERC-20 (not USDC). The pool is multi-asset, so this is normally shieldable.
      tokenX = await (await ethers.getContractFactory("MockUSDCV2")).deploy("TokenX", "TKX");
      tokenXAddr = await tokenX.getAddress();
      await tokenX.mint(aliceAddress, ethers.parseUnits("100", 6));
      await tokenX.connect(alice).approve(privacyPoolAddress, ethers.parseUnits("100", 6));
    });

    // WHY: #369 — restoring Railgun's blocklist gives governance a kill-switch for an incompatible/
    // compromised token. Before the setter existed the mapping was a permanent no-op.
    it("blocks shielding a blocklisted token", async function () {
      await privacyPool.addToBlocklist([tokenXAddr]);
      const req = makeShieldRequest(tokenXAddr, ethers.parseUnits("10", 6));
      await expect(
        privacyPool.connect(alice).shield([req], ethers.ZeroAddress)
      ).to.be.revertedWith("ShieldModule: Token blocked");
    });

    // WHY: the block is reversible governance, not permanent — removeFromBlocklist re-enables shielding.
    it("re-enables shielding after removeFromBlocklist", async function () {
      await privacyPool.addToBlocklist([tokenXAddr]);
      await privacyPool.removeFromBlocklist([tokenXAddr]);
      const req = makeShieldRequest(tokenXAddr, ethers.parseUnits("10", 6));
      await expect(privacyPool.connect(alice).shield([req], ethers.ZeroAddress)).to.not.be.reverted;
    });

    // WHY: Railgun semantics — a blocklisted token stays UNSHIELDABLE so holders can always exit; the
    // check is shield-only. Shield first (allowed), then block, then confirm the unshield isn't gated.
    it("still allows unshielding a token after it is blocklisted (exit path)", async function () {
      const value = ethers.parseUnits("100", 6);
      const npk = validNpk();
      await privacyPool.connect(alice).shield([makeShieldRequest(tokenXAddr, value, npk)], ethers.ZeroAddress);
      await privacyPool.addToBlocklist([tokenXAddr]);

      const base = value - (value * 50n) / 10000n; // net of the 0.50% shield fee
      const commitHash = computeCommitmentHash(BigInt(npk), BigInt(tokenXAddr), base);
      const unshieldTx = makeTransaction({
        merkleRoot: await privacyPool.merkleRoot(),
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("blocked-exit-null"))],
        commitments: [commitHash],
        unshield: 1,
        unshieldPreimage: { npk, token: { tokenType: 0, tokenAddress: tokenXAddr, tokenSubID: 0 }, value: base },
      });
      await expect(privacyPool.transact([unshieldTx])).to.not.be.reverted;
    });

    // WHY: #369 core-asset guard — USDC is the pool's core asset, so the owner's blocklist power must
    // never be able to stop USDC deposits. Blocklisting USDC must be impossible.
    it("cannot blocklist USDC (the pool's core asset)", async function () {
      await expect(
        privacyPool.addToBlocklist([await usdc.getAddress()])
      ).to.be.revertedWith("PrivacyPool: cannot block USDC");
    });

    // WHY: the blocklist is a governance lever — only the owner may modify it.
    it("only the owner can modify the blocklist", async function () {
      await expect(
        privacyPool.connect(attacker).addToBlocklist([tokenXAddr])
      ).to.be.revertedWith("PrivacyPool: Only owner");
      await expect(
        privacyPool.connect(attacker).removeFromBlocklist([tokenXAddr])
      ).to.be.revertedWith("PrivacyPool: Only owner");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // REENTRANCY GUARD (#369)
  // ═══════════════════════════════════════════════════════════════════

  describe("Reentrancy Guard (#369)", function () {
    let evil: Contract;
    let evilAddr: string;

    beforeEach(async function () {
      evil = await (await ethers.getContractFactory("MaliciousReentrantToken")).deploy();
      evilAddr = await evil.getAddress();
      await evil.mint(aliceAddress, ethers.parseUnits("100", 6));
      await evil.connect(alice).approve(privacyPoolAddress, ethers.parseUnits("100", 6));
    });

    // WHY: #369 hardening — a malicious token's transferFrom hook, fired during the shield deposit
    // (_transferTokenIn), must not be able to re-enter ANY guarded entry. Covers both targets.
    for (const [target, name] of [[1, "shield"], [2, "transact"]] as const) {
      it(`reverts when a shield deposit's transferFrom hook re-enters ${name}`, async function () {
        await evil.setAttack(privacyPoolAddress, target);
        const req = makeShieldRequest(evilAddr, ethers.parseUnits("10", 6));
        await expect(
          privacyPool.connect(alice).shield([req], ethers.ZeroAddress)
        ).to.be.revertedWith("PrivacyPool: reentrant call");
      });
    }

    // WHY: the OUT hook — an unshield payout's transfer hook (_transferTokenOut) re-entering a guarded
    // entry must also revert. Shield with the attack off (creates a note), then unshield with it on.
    it("reverts when an unshield payout's transfer hook re-enters transact", async function () {
      await evil.setAttack(privacyPoolAddress, 0);
      const value = ethers.parseUnits("100", 6);
      const npk = validNpk();
      await privacyPool.connect(alice).shield([makeShieldRequest(evilAddr, value, npk)], ethers.ZeroAddress);

      await evil.setAttack(privacyPoolAddress, 2); // re-enter transact from the payout transfer hook
      const base = value - (value * 50n) / 10000n;
      const commitHash = computeCommitmentHash(BigInt(npk), BigInt(evilAddr), base);
      const unshieldTx = makeTransaction({
        merkleRoot: await privacyPool.merkleRoot(),
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("evil-out-null"))],
        commitments: [commitHash],
        unshield: 1,
        unshieldPreimage: { npk, token: { tokenType: 0, tokenAddress: evilAddr, tokenSubID: 0 }, value: base },
      });
      await expect(privacyPool.transact([unshieldTx])).to.be.revertedWith("PrivacyPool: reentrant call");
    });
  });
});
