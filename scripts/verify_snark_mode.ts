// ABOUTME: Reports which verification keys the deployed PrivacyPool has registered, and checks that
// ABOUTME: it really verifies proofs by calling verify() with an all-zero proof (see verify-proof-check.ts).
/**
 * Verify SNARK Verification Mode
 *
 * Quick script to check that SNARK verification is enforced on the deployed PrivacyPool and that its
 * verification keys are registered. The pool has no verification switch (#633), so enforcement is
 * checked behaviourally: an all-zero proof must be rejected. Exits non-zero if it is accepted.
 *
 * Usage:
 *   npx hardhat run scripts/verify_snark_mode.ts --network hub
 */

import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { getNetworkConfig } from "../config/networks";
import { TESTING_ARTIFACT_CONFIGS } from "../lib/artifacts";
import { proofEnforcementCheck } from "./verify-proof-check";

async function main() {
  console.log("=== Verifying SNARK Verification Mode ===\n");

  // Load deployment. Manifests are namespaced by environment (e.g. -sepolia for testnet,
  // empty for local), matching what deploy_privacy_pool.ts writes — so this must run against
  // the manifest for the --network it was invoked with, not the local one.
  const config = getNetworkConfig();
  const suffix = config.env === "local" ? "" : `-${config.env}`;
  const manifestName = `privacy-pool-hub${suffix}.json`;
  const deploymentsDir = path.join(__dirname, "..", "deployments");
  const hubDeploymentPath = path.join(deploymentsDir, manifestName);

  if (!fs.existsSync(hubDeploymentPath)) {
    console.error(`Error: ${manifestName} not found`);
    console.error("Run deploy_privacy_pool.ts first");
    process.exit(1);
  }

  const deployment = JSON.parse(fs.readFileSync(hubDeploymentPath, "utf-8"));
  const privacyPoolAddress = deployment.contracts.privacyPool;

  console.log("PrivacyPool address:", privacyPoolAddress);

  // Get contract instance
  const privacyPool = await ethers.getContractAt("PrivacyPool", privacyPoolAddress);

  // Check which verification keys are loaded
  console.log("\n--- Verification Keys Check ---");

  // Check every shape the deploy registers. TESTING_ARTIFACT_CONFIGS is the single source of
  // truth that loadVerificationKeys iterates at deploy time, so this reports exactly which and
  // how many vkeys are actually on-chain — not a hand-picked sample.
  let loaded = 0;
  const missing: string[] = [];
  const loadedShapes: { nullifiers: number; commitments: number }[] = [];
  for (const { nullifiers, commitments } of TESTING_ARTIFACT_CONFIGS) {
    const shape = `${nullifiers}x${commitments}`;
    try {
      const vk = await privacyPool.getVerificationKey(nullifiers, commitments);
      if (vk.alpha1.x !== 0n) {
        loaded++;
        loadedShapes.push({ nullifiers, commitments });
        console.log(`  VK[${shape}]: ✓ Loaded`);
      } else {
        missing.push(shape);
        console.log(`  VK[${shape}]: ✗ Not set`);
      }
    } catch (e) {
      missing.push(shape);
      console.log(`  VK[${shape}]: ✗ Error reading`);
    }
  }

  console.log(
    `\n  ${loaded}/${TESTING_ARTIFACT_CONFIGS.length} verification keys registered on-chain`
  );
  if (missing.length > 0) {
    console.log(`  ⚠️  Missing (${missing.length}): ${missing.join(", ")}`);
  } else {
    console.log("  ✓ All expected shapes registered");
  }

  // Check that proofs are actually verified, probing a shape whose key is loaded (verify()
  // reverts for a shape without one).
  console.log("\n--- Proof Verification Check ---");
  if (loadedShapes.length === 0) {
    console.log("  ✗ No verification key loaded to probe verify() with");
    process.exitCode = 1;
  } else {
    const { nullifiers, commitments } = loadedShapes[0];
    const row = await proofEnforcementCheck(privacyPoolAddress, nullifiers, commitments);
    if (row.status === "PASS") {
      console.log(`  ✓ SNARK verification is ENFORCED (${row.detail})`);
    } else {
      console.log(`  ✗ ${row.detail}`);
      process.exitCode = 1;
    }
  }

  console.log("\n=== Verification Complete ===");
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
