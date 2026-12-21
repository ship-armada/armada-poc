// ABOUTME: Hub-wide post-deploy wiring for the PrivacyPool: the shield-pause controller.
// ABOUTME: Run on the hub after the pool and governance deploys.
/**
 * Link Privacy Pool Deployments
 *
 * Wires the Hub PrivacyPool to the other hub contracts:
 *   - Wires the ShieldPauseController if governance is deployed
 *
 * Prerequisites:
 *   - Privacy Pool contracts deployed on the hub
 *
 * Usage (local):
 *   npx hardhat run scripts/link_privacy_pool.ts --network hub
 *
 * Usage (sepolia):
 *   npx hardhat run scripts/link_privacy_pool.ts --network sepoliaHub
 */

import "dotenv/config";
import { ethers } from "hardhat";
import {
  getNetworkConfig,
  getGovernanceDeploymentFile,
  getPrivacyPoolDeploymentFile,
} from "../config/networks";
import { createNonceManager, loadDeployment } from "./deploy-utils";

async function main() {
  const [signer] = await ethers.getSigners();
  const config = getNetworkConfig();
  const nm = await createNonceManager(signer);

  console.log("=== Linking Privacy Pool Deployments ===");
  console.log(`Signer: ${signer.address}`);
  console.log(`Environment: ${config.env}`);
  console.log("");

  // Load Hub deployment
  const hubFilename = getPrivacyPoolDeploymentFile("hub");
  const hubDeployment = loadDeployment(hubFilename);
  if (!hubDeployment) {
    throw new Error(`Hub deployment not found (${hubFilename}). Run deploy_privacy_pool.ts on hub first.`);
  }

  const hubPoolAddress = hubDeployment.contracts.privacyPool;
  console.log(`Hub PrivacyPool: ${hubPoolAddress}`);

  // Get PrivacyPool contract instance
  const privacyPool = await ethers.getContractAt("PrivacyPool", hubPoolAddress);

  // Wire ShieldPauseController to Hub PrivacyPool (if governance is deployed)
  const govFilenameForPause = getGovernanceDeploymentFile();
  const govDeploymentForPause = loadDeployment(govFilenameForPause);
  if (govDeploymentForPause?.contracts?.shieldPauseController) {
    const shieldPauseAddress = govDeploymentForPause.contracts.shieldPauseController;
    console.log("Setting ShieldPauseController on Hub PrivacyPool...");
    await (await privacyPool.setShieldPauseContract(shieldPauseAddress, nm.override())).wait();
    console.log(`  shieldPauseContract set to: ${shieldPauseAddress}`);
    console.log("");
  } else {
    console.log("ShieldPauseController: governance not deployed, skipping");
    console.log("");
  }

  console.log("");
  console.log("=== Linking Complete ===");
  console.log("");
  console.log("Summary:");
  console.log(`  Hub PrivacyPool: ${hubPoolAddress}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
