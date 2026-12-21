// ABOUTME: Hardhat integration hardening tests for the single-chain privacy pool (proof bypass).
// ABOUTME: Covers lifecycle, fee accounting, concurrency, multi-asset unshield, note validation, batching, root history.
/**
 * Privacy Pool Integration Hardening Tests
 *
 * Additional integration tests covering complex scenarios:
 * 1. Multi-shield batch → transact → unshield (full lifecycle)
 * 2. Fee accounting end-to-end (shield + unshield fees → treasury)
 * 3. Multiple concurrent users in same block
 * 4. Batch transact with mixed operations
 * 5. Sequential shields preserve merkle root history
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

describe("Privacy Pool Integration Hardening", function () {
  let usdc: Contract;
  let privacyPool: Contract;
  let merkleModule: Contract;
  let verifierModule: Contract;
  let shieldModule: Contract;
  let transactModule: Contract;

  let deployer: Signer;
  let alice: Signer;
  let bob: Signer;
  let charlie: Signer;

  let deployerAddress: string;
  let aliceAddress: string;
  let bobAddress: string;
  let charlieAddress: string;
  let privacyPoolAddress: string;
  let treasuryAddress: string;

  let poseidon: any;
  let F: any;

  before(async function () {
    [deployer, alice, bob, charlie] = await ethers.getSigners();
    deployerAddress = await deployer.getAddress();
    aliceAddress = await alice.getAddress();
    bobAddress = await bob.getAddress();
    charlieAddress = await charlie.getAddress();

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

    await loadVerificationKeys(privacyPool, TESTING_ARTIFACT_CONFIGS, false);
    await privacyPool.setSkipProofVerification(true);
    treasuryAddress = deployerAddress;
    await privacyPool.setShieldFee(50); // 0.50%
  });

  // ═══════════════════════════════════════════════════════════════════
  // Helper functions
  // ═══════════════════════════════════════════════════════════════════

  function validNpk(seed: string): string {
    const raw = BigInt(ethers.keccak256(ethers.toUtf8Bytes(seed)));
    return ethers.zeroPadValue(ethers.toBeHex(raw % SNARK_SCALAR_FIELD), 32);
  }

  function makeShieldRequest(token: string, amount: bigint, npkSeed: string) {
    return {
      preimage: {
        npk: validNpk(npkSeed),
        token: { tokenType: 0, tokenAddress: token, tokenSubID: 0 },
        value: amount,
      },
      ciphertext: {
        encryptedBundle: [
          ethers.keccak256(ethers.toUtf8Bytes(`enc1-${npkSeed}`)),
          ethers.keccak256(ethers.toUtf8Bytes(`enc2-${npkSeed}`)),
          ethers.keccak256(ethers.toUtf8Bytes(`enc3-${npkSeed}`)),
        ],
        shieldKey: ethers.keccak256(ethers.toUtf8Bytes(`key-${npkSeed}`)),
      },
    };
  }

  function computeCommitmentHash(npkBigInt: bigint, tokenId: bigint, value: bigint): string {
    const hash = poseidon([F.e(npkBigInt), F.e(tokenId), F.e(value)]);
    return ethers.zeroPadValue(ethers.toBeHex(BigInt(F.toString(hash))), 32);
  }

  function makeTransaction(opts: {
    merkleRoot: string;
    nullifiers: string[];
    commitments: string[];
    unshield?: number;
    unshieldPreimage?: any;
    ciphertextCount?: number;
    adaptParams?: string;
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
        adaptParams: opts.adaptParams ?? ethers.ZeroHash,
        commitmentCiphertext: ciphertext,
      },
      unshieldPreimage: opts.unshieldPreimage ?? {
        npk: ethers.ZeroHash,
        token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0 },
        value: 0,
      },
    };
  }

  async function shieldAndGetRoot(signer: Signer, amount: bigint, npkSeed: string): Promise<string> {
    const signerAddr = await signer.getAddress();
    const usdcAddr = await usdc.getAddress();
    await usdc.mint(signerAddr, amount);
    await usdc.connect(signer).approve(privacyPoolAddress, amount);
    await privacyPool.connect(signer).shield([makeShieldRequest(usdcAddr, amount, npkSeed)], ethers.ZeroAddress);
    return await privacyPool.merkleRoot();
  }

  // ═══════════════════════════════════════════════════════════════════
  // TEST 1: Multi-shield batch → transact → unshield lifecycle
  // ═══════════════════════════════════════════════════════════════════

  describe("Full Lifecycle: batch shield → transact → unshield", function () {
    it("should complete multi-shield, transact, and local unshield", async function () {
      const usdcAddr = await usdc.getAddress();
      const SHIELD_EACH = ethers.parseUnits("20", 6); // 20 USDC each
      const SHIELD_COUNT = 5;
      const totalShield = SHIELD_EACH * BigInt(SHIELD_COUNT);

      // Step 1: Batch shield 5 notes
      await usdc.mint(aliceAddress, totalShield);
      await usdc.connect(alice).approve(privacyPoolAddress, totalShield);

      const requests = Array.from({ length: SHIELD_COUNT }, (_, i) =>
        makeShieldRequest(usdcAddr, SHIELD_EACH, `lifecycle-${i}`)
      );
      await privacyPool.connect(alice).shield(requests, ethers.ZeroAddress);

      const root = await privacyPool.merkleRoot();
      const nextLeaf = await privacyPool.nextLeafIndex();
      expect(nextLeaf).to.be.gte(SHIELD_COUNT);

      // Step 2: Transact (private transfer — 1 nullifier, 2 new commitments)
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("lifecycle-null-1"));
      const newCommit1 = ethers.keccak256(ethers.toUtf8Bytes("lifecycle-commit-1"));
      const newCommit2 = ethers.keccak256(ethers.toUtf8Bytes("lifecycle-commit-2"));

      const txData = makeTransaction({
        merkleRoot: root,
        nullifiers: [nullifier],
        commitments: [newCommit1, newCommit2],
      });

      await privacyPool.transact([txData]);
      const rootAfterTransact = await privacyPool.merkleRoot();
      expect(rootAfterTransact).to.not.equal(root);

      // Step 3: Unshield to Bob
      const unshieldValue = ethers.parseUnits("15", 6);
      const npkBigInt = BigInt(bobAddress);
      const tokenId = BigInt(usdcAddr);
      const unshieldCommitHash = computeCommitmentHash(npkBigInt, tokenId, unshieldValue);
      const changeCommit = ethers.keccak256(ethers.toUtf8Bytes("lifecycle-change"));

      const unshieldTx = makeTransaction({
        merkleRoot: rootAfterTransact,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("lifecycle-null-2"))],
        commitments: [changeCommit, unshieldCommitHash],
        unshield: 1,
        unshieldPreimage: {
          npk: ethers.zeroPadValue(bobAddress, 32),
          token: { tokenType: 0, tokenAddress: usdcAddr, tokenSubID: 0 },
          value: unshieldValue,
        },
      });

      const bobBalanceBefore = await usdc.balanceOf(bobAddress);
      await privacyPool.transact([unshieldTx]);
      const bobBalanceAfter = await usdc.balanceOf(bobAddress);

      // Bob should receive unshieldValue minus unshield fee
      // Unshield fee is 0 by default, so bob gets full amount
      expect(bobBalanceAfter - bobBalanceBefore).to.equal(unshieldValue);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // TEST 2: Fee accounting end-to-end
  // ═══════════════════════════════════════════════════════════════════

  describe("Fee Accounting End-to-End", function () {
    it("should correctly account shield fees to treasury", async function () {
      const usdcAddr = await usdc.getAddress();
      const AMOUNT = ethers.parseUnits("1000", 6); // 1000 USDC

      const treasuryBefore = await usdc.balanceOf(treasuryAddress);
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);

      await usdc.mint(aliceAddress, AMOUNT);
      await usdc.connect(alice).approve(privacyPoolAddress, AMOUNT);
      await privacyPool.connect(alice).shield([makeShieldRequest(usdcAddr, AMOUNT, "fee-test")], ethers.ZeroAddress);

      const treasuryAfter = await usdc.balanceOf(treasuryAddress);
      const poolAfter = await usdc.balanceOf(privacyPoolAddress);

      // Shield fee is 50 bps = 0.50%
      const expectedFee = AMOUNT * 50n / 10000n; // 5 USDC
      const expectedBase = AMOUNT - expectedFee; // 995 USDC

      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);
      expect(poolAfter - poolBefore).to.equal(expectedBase);
      // Total conservation: fee + base = original amount
      expect(expectedFee + expectedBase).to.equal(AMOUNT);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // TEST 3: Multiple concurrent users
  // ═══════════════════════════════════════════════════════════════════

  describe("Concurrent Users", function () {
    it("multiple users can shield in separate transactions in same block context", async function () {
      const usdcAddr = await usdc.getAddress();
      const AMOUNT = ethers.parseUnits("50", 6);

      // Mint and approve for all users
      await usdc.mint(aliceAddress, AMOUNT);
      await usdc.mint(bobAddress, AMOUNT);
      await usdc.mint(charlieAddress, AMOUNT);
      await usdc.connect(alice).approve(privacyPoolAddress, AMOUNT);
      await usdc.connect(bob).approve(privacyPoolAddress, AMOUNT);
      await usdc.connect(charlie).approve(privacyPoolAddress, AMOUNT);

      const rootBefore = await privacyPool.merkleRoot();

      // All three users shield
      await privacyPool.connect(alice).shield([makeShieldRequest(usdcAddr, AMOUNT, "concurrent-alice")], ethers.ZeroAddress);
      const rootAfterAlice = await privacyPool.merkleRoot();

      await privacyPool.connect(bob).shield([makeShieldRequest(usdcAddr, AMOUNT, "concurrent-bob")], ethers.ZeroAddress);
      const rootAfterBob = await privacyPool.merkleRoot();

      await privacyPool.connect(charlie).shield([makeShieldRequest(usdcAddr, AMOUNT, "concurrent-charlie")], ethers.ZeroAddress);
      const rootAfterCharlie = await privacyPool.merkleRoot();

      // Each should produce a unique root
      expect(rootAfterAlice).to.not.equal(rootBefore);
      expect(rootAfterBob).to.not.equal(rootAfterAlice);
      expect(rootAfterCharlie).to.not.equal(rootAfterBob);

      // All roots should be in history
      expect(await privacyPool.rootHistory(0, rootAfterAlice)).to.be.true;
      expect(await privacyPool.rootHistory(0, rootAfterBob)).to.be.true;
      expect(await privacyPool.rootHistory(0, rootAfterCharlie)).to.be.true;
    });

    it("users can transact using different historical roots", async function () {
      // After concurrent shields above, Alice and Bob each use a different root
      const roots: string[] = [];

      // Shield two notes to create two roots
      const root1 = await shieldAndGetRoot(alice, ethers.parseUnits("10", 6), "multi-root-1");
      roots.push(root1);
      const root2 = await shieldAndGetRoot(bob, ethers.parseUnits("10", 6), "multi-root-2");
      roots.push(root2);

      // Transact using root1 (older root)
      const tx1 = makeTransaction({
        merkleRoot: root1,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("multi-root-null-1"))],
        commitments: [ethers.keccak256(ethers.toUtf8Bytes("multi-root-commit-1"))],
      });
      await expect(privacyPool.transact([tx1])).to.not.be.reverted;

      // Transact using root2 (newer root)
      const tx2 = makeTransaction({
        merkleRoot: root2,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("multi-root-null-2"))],
        commitments: [ethers.keccak256(ethers.toUtf8Bytes("multi-root-commit-2"))],
      });
      await expect(privacyPool.transact([tx2])).to.not.be.reverted;
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // The pool is multi-asset: any non-blocklisted ERC-20 note unshields
  // ═══════════════════════════════════════════════════════════════════

  describe("Multi-Asset Local Unshield", function () {
    const NOTE_VALUE = ethers.parseUnits("40", 6);
    let junk: Contract;
    let junkAddr: string;

    before(async function () {
      // Any non-blocklisted ERC-20 can be shielded; this one stands in for an arbitrary token.
      const MockUSDCV2 = await ethers.getContractFactory("MockUSDCV2");
      junk = await MockUSDCV2.deploy("Junk", "JNK");
      junkAddr = await junk.getAddress();
      await junk.mint(aliceAddress, NOTE_VALUE * 2n);
      await junk.connect(alice).approve(privacyPoolAddress, NOTE_VALUE * 2n);
      await privacyPool.connect(alice).shield(
        [makeShieldRequest(junkAddr, NOTE_VALUE * 2n, "junk-shield")],
        ethers.ZeroAddress
      );
    });

    // WHY: USDC is the pool's core asset, but the pool stays multi-asset, so a non-USDC note
    // must unshield locally in its own token.
    it("still unshields a non-USDC note locally in its own token", async function () {
      const root = await privacyPool.merkleRoot();
      const npk = ethers.zeroPadValue(charlieAddress, 32);
      const tx = makeTransaction({
        merkleRoot: root,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("junk-local-null"))],
        commitments: [computeCommitmentHash(BigInt(charlieAddress), BigInt(junkAddr), NOTE_VALUE)],
        unshield: 1,
        unshieldPreimage: {
          npk,
          token: { tokenType: 0, tokenAddress: junkAddr, tokenSubID: 0 },
          value: NOTE_VALUE,
        },
      });

      const before = await junk.balanceOf(charlieAddress);
      await privacyPool.transact([tx]);
      expect((await junk.balanceOf(charlieAddress)) - before).to.equal(NOTE_VALUE);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // Unshield note validation (#606)
  // ═══════════════════════════════════════════════════════════════════

  describe("Unshield Note Validation", function () {
    const VALUE = ethers.parseUnits("10", 6);
    let usdcAddr: string;

    before(async function () {
      usdcAddr = await usdc.getAddress();
      await shieldAndGetRoot(alice, ethers.parseUnits("200", 6), "note-validation-backing");
    });

    // Builds an unshield whose committed hash matches the preimage. Poseidon reduces its
    // inputs mod q, so an npk at or above the field hashes like npk mod q.
    function unshieldTx(npk: bigint, value: bigint, root: string, nullSeed: string) {
      return makeTransaction({
        merkleRoot: root,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes(nullSeed))],
        commitments: [computeCommitmentHash(npk % SNARK_SCALAR_FIELD, BigInt(usdcAddr), value)],
        unshield: 1,
        unshieldPreimage: {
          npk: ethers.zeroPadValue(ethers.toBeHex(npk), 32),
          token: { tokenType: 0, tokenAddress: usdcAddr, tokenSubID: 0 },
          value,
        },
      });
    }

    // WHY: npk and npk + q hash to the same commitment but truncate to different addresses, so
    // without a range check anyone holding a pending unshield could re-point it at an address
    // nobody controls (the nullifiers are spent and the funds are lost).
    it("rejects a local unshield whose npk is not a canonical field element", async function () {
      const root = await privacyPool.merkleRoot();
      const aliased = BigInt(bobAddress) + SNARK_SCALAR_FIELD;
      const poolBefore = await usdc.balanceOf(privacyPoolAddress);

      await expect(privacyPool.transact([unshieldTx(aliased, VALUE, root, "npk-alias-local")]))
        .to.be.revertedWith("TransactModule: Invalid Unshield NPK");
      expect(await usdc.balanceOf(privacyPoolAddress)).to.equal(poolBefore);
    });

    // WHY: the same aliasing would let a note committed to npk = pool be submitted with
    // npk = pool + q, which hashes identically but truncates to another address, slipping
    // past the unshield-to-pool guard (#364).
    it("rejects a local unshield to an aliased pool npk", async function () {
      const root = await privacyPool.merkleRoot();
      const aliasedPool = BigInt(privacyPoolAddress) + SNARK_SCALAR_FIELD;
      const tx = unshieldTx(aliasedPool, VALUE, root, "npk-alias-pool");

      await expect(privacyPool.transact([tx])).to.be.revertedWith("TransactModule: Invalid Unshield NPK");
    });

    // WHY: a zero-value unshield moves nothing but still emits an Unshield event; upstream
    // rejects it, and so must we.
    it("rejects a zero-value unshield", async function () {
      const root = await privacyPool.merkleRoot();
      await expect(privacyPool.transact([unshieldTx(BigInt(bobAddress), 0n, root, "zero-value")]))
        .to.be.revertedWith("TransactModule: Invalid Unshield Value");
    });

    // WHY: an ERC-20 note's tokenSubID is not part of its commitment hash, so a submitter could put
    // any value there and have it appear in the Unshield event. Canonical ERC-20 notes use 0.
    it("rejects an ERC-20 unshield with a non-zero tokenSubID", async function () {
      const root = await privacyPool.merkleRoot();
      const tx = unshieldTx(BigInt(bobAddress), VALUE, root, "nonzero-subid");
      tx.unshieldPreimage.token.tokenSubID = 7;
      await expect(privacyPool.transact([tx])).to.be.revertedWith("TransactModule: Invalid Unshield Token");
    });

    it("still allows a well-formed local unshield", async function () {
      const root = await privacyPool.merkleRoot();
      const before = await usdc.balanceOf(charlieAddress);
      await privacyPool.transact([unshieldTx(BigInt(charlieAddress), VALUE, root, "valid-local")]);
      expect((await usdc.balanceOf(charlieAddress)) - before).to.equal(VALUE);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // TEST 4: Batched transact with mixed operations
  // ═══════════════════════════════════════════════════════════════════

  describe("Batched Mixed Transact", function () {
    it("should process multiple transactions in single call", async function () {
      const root = await shieldAndGetRoot(alice, ethers.parseUnits("200", 6), "batch-mixed");

      // Transaction 1: Pure private transfer (no unshield)
      const tx1 = makeTransaction({
        merkleRoot: root,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("batch-null-1"))],
        commitments: [
          ethers.keccak256(ethers.toUtf8Bytes("batch-commit-1a")),
          ethers.keccak256(ethers.toUtf8Bytes("batch-commit-1b")),
        ],
      });

      // Transaction 2: Another private transfer
      const tx2 = makeTransaction({
        merkleRoot: root,
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("batch-null-2"))],
        commitments: [
          ethers.keccak256(ethers.toUtf8Bytes("batch-commit-2a")),
        ],
      });

      const nextLeafBefore = await privacyPool.nextLeafIndex();
      await privacyPool.transact([tx1, tx2]);
      const nextLeafAfter = await privacyPool.nextLeafIndex();

      // 3 new commitments inserted (2 from tx1 + 1 from tx2)
      expect(nextLeafAfter - nextLeafBefore).to.equal(3);

      // Both nullifiers should be spent
      expect(await privacyPool.nullifiers(0, ethers.keccak256(ethers.toUtf8Bytes("batch-null-1")))).to.be.true;
      expect(await privacyPool.nullifiers(0, ethers.keccak256(ethers.toUtf8Bytes("batch-null-2")))).to.be.true;
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // TEST 5: Sequential shields preserve merkle root history
  // ═══════════════════════════════════════════════════════════════════

  describe("Merkle Root History Preservation", function () {
    it("all historical roots remain valid for proofs", async function () {
      const roots: string[] = [];

      // Perform 5 sequential shields, recording each root
      for (let i = 0; i < 5; i++) {
        const root = await shieldAndGetRoot(alice, ethers.parseUnits("5", 6), `history-${i}`);
        roots.push(root);
      }

      // All 5 roots should be in history
      for (let i = 0; i < roots.length; i++) {
        const isValid = await privacyPool.rootHistory(0, roots[i]);
        expect(isValid).to.be.true;
      }

      // Any of these roots can be used in a transact
      const tx = makeTransaction({
        merkleRoot: roots[0], // Use the oldest root
        nullifiers: [ethers.keccak256(ethers.toUtf8Bytes("history-old-null"))],
        commitments: [ethers.keccak256(ethers.toUtf8Bytes("history-old-commit"))],
      });
      await expect(privacyPool.transact([tx])).to.not.be.reverted;
    });
  });
});
