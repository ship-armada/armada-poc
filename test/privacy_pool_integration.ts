// ABOUTME: Hardhat integration tests for the modular privacy pool on a single chain.
// ABOUTME: Deploys PrivacyPool + modules against MockUSDCV2 and exercises local shield and unshield.
/**
 * Privacy Pool Integration Tests
 *
 * Tests for the modular privacy pool architecture:
 *   - PrivacyPool router + Modules (Merkle, Verifier, Shield, Transact)
 *
 * Tests cover:
 *   1. Local shield
 *   2. Local unshield (transact)
 */

import { expect } from "chai";
import { ethers } from "hardhat";
import { Contract, Signer } from "ethers";
import * as fs from "fs";
import * as path from "path";
// @ts-ignore - circomlibjs doesn't have types
import { buildPoseidon } from "circomlibjs";

// Load Poseidon bytecode for deployment
const poseidonBytecode = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "lib", "poseidon_bytecode.json"), "utf-8")
);

// Import artifact loading for verification keys
import {
  loadVerificationKeys,
  TESTING_ARTIFACT_CONFIGS,
} from "../lib/artifacts";

describe("Privacy Pool Integration", function () {
  // Contracts
  let usdc: Contract;
  let privacyPool: Contract;
  let merkleModule: Contract;
  let verifierModule: Contract;
  let shieldModule: Contract;
  let transactModule: Contract;

  // Signers
  let deployer: Signer;
  let alice: Signer;
  let bob: Signer;

  // Addresses
  let deployerAddress: string;
  let aliceAddress: string;
  let bobAddress: string;
  let privacyPoolAddress: string;
  let treasuryAddress: string;

  before(async function () {
    [deployer, alice, bob] = await ethers.getSigners();
    deployerAddress = await deployer.getAddress();
    aliceAddress = await alice.getAddress();
    bobAddress = await bob.getAddress();

    // Configure treasury as deployer
    treasuryAddress = deployerAddress;

    // Deploy the pool, its modules and USDC
    await deployPool();

    // Configure shield fee: 50 bps (0.50%)
    await privacyPool.setShieldFee(50);
  });

  async function deployPool() {
    console.log("Deploying privacy pool...");

    // Deploy MockUSDCV2
    const MockUSDCV2 = await ethers.getContractFactory("MockUSDCV2");
    usdc = await MockUSDCV2.deploy("Mock USDC", "USDC");
    await usdc.waitForDeployment();

    // Deploy PoseidonT3 library (required by MerkleModule)
    const poseidonT3Tx = await deployer.sendTransaction({
      data: poseidonBytecode.PoseidonT3.bytecode,
    });
    const poseidonT3Receipt = await poseidonT3Tx.wait();
    const poseidonT3Address = poseidonT3Receipt!.contractAddress!;

    // Deploy PoseidonT4 library (required by ShieldModule, TransactModule)
    const poseidonT4Tx = await deployer.sendTransaction({
      data: poseidonBytecode.PoseidonT4.bytecode,
    });
    const poseidonT4Receipt = await poseidonT4Tx.wait();
    const poseidonT4Address = poseidonT4Receipt!.contractAddress!;

    // Deploy modules with library linking
    const MerkleModule = await ethers.getContractFactory("MerkleModule", {
      libraries: {
        PoseidonT3: poseidonT3Address,
      },
    });
    merkleModule = await MerkleModule.deploy();
    await merkleModule.waitForDeployment();

    const VerifierModule = await ethers.getContractFactory("VerifierModule");
    verifierModule = await VerifierModule.deploy();
    await verifierModule.waitForDeployment();

    const ShieldModule = await ethers.getContractFactory("ShieldModule", {
      libraries: {
        PoseidonT4: poseidonT4Address,
      },
    });
    shieldModule = await ShieldModule.deploy();
    await shieldModule.waitForDeployment();

    const TransactModule = await ethers.getContractFactory("TransactModule", {
      libraries: {
        PoseidonT4: poseidonT4Address,
      },
    });
    transactModule = await TransactModule.deploy();
    await transactModule.waitForDeployment();

    // Deploy PrivacyPool router
    // Test-only pool whose proof verification can be switched off (no proofs are generated here).
    const PrivacyPool = await ethers.getContractFactory("PrivacyPoolProofBypass");
    privacyPool = await PrivacyPool.deploy();
    await privacyPool.waitForDeployment();
    privacyPoolAddress = await privacyPool.getAddress();

    // Initialize PrivacyPool
    await privacyPool.initialize(
      await shieldModule.getAddress(),
      await transactModule.getAddress(),
      await merkleModule.getAddress(),
      await verifierModule.getAddress(),
      await usdc.getAddress(),
      deployerAddress,
      treasuryAddress
    );

    // Load verification keys for SNARK proof verification
    console.log("  Loading verification keys...");
    await loadVerificationKeys(privacyPool, TESTING_ARTIFACT_CONFIGS, false);

    console.log("  PrivacyPool:", privacyPoolAddress);
  }


  describe("Local Operations", function () {
    const SHIELD_AMOUNT = ethers.parseUnits("100", 6); // 100 USDC

    beforeEach(async function () {
      // Mint USDC to Alice
      await usdc.mint(aliceAddress, SHIELD_AMOUNT * 2n);
    });

    it("should shield tokens locally", async function () {
      // Approve PrivacyPool to spend USDC
      await usdc.connect(alice).approve(privacyPoolAddress, SHIELD_AMOUNT);

      // Create shield request with correct structure:
      // ShieldRequest { preimage: CommitmentPreimage, ciphertext: ShieldCiphertext }
      // CommitmentPreimage { npk: bytes32, token: TokenData, value: uint120 }
      // TokenData { tokenType: TokenType, tokenAddress: address, tokenSubID: uint256 }
      // ShieldCiphertext { encryptedBundle: bytes32[3], shieldKey: bytes32 }

      // npk must be < SNARK_SCALAR_FIELD (21888242871839275222246405745257275088548364400416034343698204186575808495617)
      // Use a simple value that's definitely in range
      const SNARK_SCALAR_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
      const rawNpk = BigInt(ethers.keccak256(ethers.toUtf8Bytes("alice-npk")));
      const validNpk = rawNpk % SNARK_SCALAR_FIELD;
      const npk = ethers.zeroPadValue(ethers.toBeHex(validNpk), 32);

      const encryptedBundle: [string, string, string] = [
        ethers.keccak256(ethers.toUtf8Bytes("enc1")),
        ethers.keccak256(ethers.toUtf8Bytes("enc2")),
        ethers.keccak256(ethers.toUtf8Bytes("enc3")),
      ];
      const shieldKey = ethers.keccak256(ethers.toUtf8Bytes("shield-key"));

      const shieldRequest = {
        preimage: {
          npk: npk,
          token: {
            tokenType: 0, // ERC20
            tokenAddress: await usdc.getAddress(),
            tokenSubID: 0,
          },
          value: SHIELD_AMOUNT,
        },
        ciphertext: {
          encryptedBundle: encryptedBundle,
          shieldKey: shieldKey,
        },
      };

      // Execute shield
      const treasuryBalanceBefore = await usdc.balanceOf(treasuryAddress);
      const tx = await privacyPool.connect(alice).shield([shieldRequest], ethers.ZeroAddress);
      await tx.wait();

      // 50 bps fee: base = 100 - (100 * 50 / 10000) = 99.50 USDC, fee = 0.50 USDC
      const EXPECTED_FEE = SHIELD_AMOUNT * 50n / 10000n; // 500000 (0.50 USDC)
      const EXPECTED_BASE = SHIELD_AMOUNT - EXPECTED_FEE;  // 99500000 (99.50 USDC)

      // Verify pool received base amount
      const poolBalance = await usdc.balanceOf(privacyPoolAddress);
      expect(poolBalance).to.equal(EXPECTED_BASE);

      // Verify treasury received fee
      const treasuryBalanceAfter = await usdc.balanceOf(treasuryAddress);
      expect(treasuryBalanceAfter - treasuryBalanceBefore).to.equal(EXPECTED_FEE);

      // Verify merkle root changed (tree number should still be 0)
      const treeNumber = await privacyPool.treeNumber();
      expect(treeNumber).to.equal(0);

      // Merkle root should not be zero anymore
      const root = await privacyPool.merkleRoot();
      expect(root).to.not.equal(ethers.ZeroHash);
    });
  });

  describe("Local Unshield", function () {
    const SHIELD_AMOUNT = ethers.parseUnits("100", 6); // 100 USDC
    const UNSHIELD_AMOUNT = ethers.parseUnits("50", 6); // 50 USDC

    let poseidon: any;
    let F: any;

    before(async function () {
      // Initialize Poseidon for commitment hashing
      poseidon = await buildPoseidon();
      F = poseidon.F;

      // Skip SNARK proof verification (test-only pool)
      await privacyPool.setSkipProofVerification(true);

      // Mint USDC to Alice and shield to fund the pool
      await usdc.mint(aliceAddress, SHIELD_AMOUNT);
      await usdc.connect(alice).approve(privacyPoolAddress, SHIELD_AMOUNT);

      const SNARK_SCALAR_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
      const rawNpk = BigInt(ethers.keccak256(ethers.toUtf8Bytes("alice-unshield-test-npk")));
      const validNpk = rawNpk % SNARK_SCALAR_FIELD;
      const npk = ethers.zeroPadValue(ethers.toBeHex(validNpk), 32);

      const shieldRequest = {
        preimage: {
          npk: npk,
          token: {
            tokenType: 0,
            tokenAddress: await usdc.getAddress(),
            tokenSubID: 0,
          },
          value: SHIELD_AMOUNT,
        },
        ciphertext: {
          encryptedBundle: [
            ethers.keccak256(ethers.toUtf8Bytes("unshield-enc1")),
            ethers.keccak256(ethers.toUtf8Bytes("unshield-enc2")),
            ethers.keccak256(ethers.toUtf8Bytes("unshield-enc3")),
          ],
          shieldKey: ethers.keccak256(ethers.toUtf8Bytes("unshield-key")),
        },
      };

      await privacyPool.connect(alice).shield([shieldRequest], ethers.ZeroAddress);
    });

    after(async function () {
      // Switch proof verification back on after these tests
      await privacyPool.setSkipProofVerification(false);
    });

    // WHY: End-to-end check of the unshield exit path through the router: transact() must
    // validate the unshield note against its Poseidon commitment and pay the recipient encoded in
    // the npk the full note value. Unshields are free, so no fee reaches the treasury.
    it("should unshield to a recipient end-to-end", async function () {
      // Get current merkle root (valid after the shield in before())
      const merkleRoot = await privacyPool.merkleRoot();

      // Compute the unshield commitment hash using Poseidon
      // npk is Bob's address encoded as bytes32 (the unshield recipient)
      const npkBigInt = BigInt(bobAddress);
      const usdcAddress = await usdc.getAddress();
      const tokenId = BigInt(usdcAddress); // For ERC20: bytes32(uint256(uint160(tokenAddress)))
      const valueBigInt = BigInt(UNSHIELD_AMOUNT);

      const commitmentHash = poseidon([F.e(npkBigInt), F.e(tokenId), F.e(valueBigInt)]);
      const commitmentHashBytes32 = ethers.zeroPadValue(
        ethers.toBeHex(BigInt(F.toString(commitmentHash))),
        32
      );

      // Use a unique nullifier
      const nullifier = ethers.keccak256(ethers.toUtf8Bytes("unshield-nullifier-1"));

      // Construct the Transaction struct
      const transaction = {
        proof: {
          a: { x: 0, y: 0 },
          b: { x: [0, 0], y: [0, 0] },
          c: { x: 0, y: 0 },
        },
        merkleRoot: merkleRoot,
        nullifiers: [nullifier],
        commitments: [commitmentHashBytes32], // Single commitment = unshield output
        boundParams: {
          treeNumber: 0,
          minGasPrice: 0,
          unshield: 1, // UnshieldType.NORMAL
          chainID: 31337,
          adaptContract: ethers.ZeroAddress,
          adaptParams: ethers.ZeroHash,
          commitmentCiphertext: [], // length = commitments.length - 1 = 0
        },
        unshieldPreimage: {
          npk: ethers.zeroPadValue(bobAddress, 32),
          token: {
            tokenType: 0,
            tokenAddress: usdcAddress,
            tokenSubID: 0,
          },
          value: UNSHIELD_AMOUNT,
        },
      };

      // Record balances before
      const recipientBalanceBefore = await usdc.balanceOf(bobAddress);
      const poolBalanceBefore = await usdc.balanceOf(privacyPoolAddress);
      const treasuryBalanceBefore = await usdc.balanceOf(treasuryAddress);

      // Execute the local unshield
      const tx = await privacyPool.transact([transaction]);
      await tx.wait();

      // Verify: Recipient (Bob) received the full UNSHIELD_AMOUNT
      const recipientBalanceAfter = await usdc.balanceOf(bobAddress);
      expect(recipientBalanceAfter - recipientBalanceBefore).to.equal(UNSHIELD_AMOUNT);

      // Verify: the pool paid out exactly UNSHIELD_AMOUNT and the treasury took no fee
      const poolBalanceAfter = await usdc.balanceOf(privacyPoolAddress);
      expect(poolBalanceBefore - poolBalanceAfter).to.equal(UNSHIELD_AMOUNT);
      const treasuryBalanceAfter = await usdc.balanceOf(treasuryAddress);
      expect(treasuryBalanceAfter).to.equal(treasuryBalanceBefore);

      // Verify: the spent nullifier is marked
      expect(await privacyPool.nullifiers(0, nullifier)).to.equal(true);
    });
  });

  describe("Verification Keys", function () {
    it("should have verification keys loaded", async function () {
      // Check that verification keys are set for common circuit configurations
      // A key is set if alpha1.x != 0
      const key1x2 = await privacyPool.getVerificationKey(1, 2);
      expect(key1x2.alpha1.x).to.not.equal(0n);

      const key2x2 = await privacyPool.getVerificationKey(2, 2);
      expect(key2x2.alpha1.x).to.not.equal(0n);
    });

    it("should have proof verification switched back on", async function () {
      // The local unshield tests switch proof skipping on and back off; later tests must see
      // real SNARK verification. (The production pool has no switch at all, #633.)
      expect(await privacyPool.skipProofVerification()).to.equal(false);
    });
  });
});
