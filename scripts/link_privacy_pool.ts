// ABOUTME: Hub-wide post-deploy wiring for the PrivacyPool: yield adapter, adapter registry, and
// ABOUTME: shield-pause controller. Run on the hub after the pool, governance, and yield deploys.
/**
 * Link Privacy Pool Deployments
 *
 * Wires the Hub PrivacyPool to the other hub contracts:
 *   - Configures ArmadaYieldAdapter if deployed (and points the pool at the adapter registry)
 *   - Wires the ShieldPauseController if governance is deployed
 *
 * These steps are once-only; the adapter-registry pointer is set-once on the pool.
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
  getYieldDeploymentFile,
} from "../config/networks";
import { createNonceManager, loadDeployment, timelockCall } from "./deploy-utils";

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

  // Configure ArmadaYieldAdapter if yield is deployed
  const yieldFilename = getYieldDeploymentFile();
  const yieldDeployment = loadDeployment(yieldFilename);
  if (yieldDeployment?.contracts?.armadaYieldAdapter) {
    const adapterAddress = yieldDeployment.contracts.armadaYieldAdapter;
    console.log("");
    console.log("Configuring ArmadaYieldAdapter...");
    const adapter = await ethers.getContractAt("ArmadaYieldAdapter", adapterAddress);

    // Idempotent: if the adapter is already pointing at this pool, skip the setter — the
    // call would revert under "not owner" after Phase 6 transfers adapter ownership to the
    // timelock, but the desired end-state is already in place so this is a clean no-op.
    const currentPool: string = await adapter.privacyPool();
    if (currentPool.toLowerCase() === hubPoolAddress.toLowerCase()) {
      console.log(`  Adapter privacy pool already set to: ${hubPoolAddress} (skip)`);
    } else {
      await (await adapter.setPrivacyPool(hubPoolAddress, nm.override())).wait();
      console.log(`  Adapter privacy pool set to: ${hubPoolAddress}`);
    }
    // Authorize adapter in governance adapter registry. Both local (Anvil impersonation)
    // and non-local (real timelock schedule + wait + execute) paths are now handled inside
    // timelockCall — see scripts/deploy-utils.ts. Non-local requires the deployer to hold
    // PROPOSER_ROLE + EXECUTOR_ROLE on the timelock (granted in deploy_governance.ts).
    const govFilename = getGovernanceDeploymentFile();
    const govDeployment = loadDeployment(govFilename);
    if (govDeployment?.contracts?.adapterRegistry && govDeployment?.contracts?.timelockController) {
      const timelockAddr = govDeployment.contracts.timelockController;
      const registryAddr = govDeployment.contracts.adapterRegistry;
      const registry = await ethers.getContractAt("AdapterRegistry", registryAddr);
      const calldata = registry.interface.encodeFunctionData("authorizeAdapter", [adapterAddress]);
      await timelockCall(
        timelockAddr,
        registryAddr,
        calldata,
        "AdapterRegistry.authorizeAdapter()",
        nm,
      );

      // Point the pool at the registry so ShieldModule derives fee-exempt shield privilege from it
      // (issue #370). setAdapterRegistry is set-once — idempotent: skip if already pointing at this
      // registry, since a second call would revert on the set-once guard.
      const currentRegistry: string = await privacyPool.adapterRegistry();
      if (currentRegistry.toLowerCase() === registryAddr.toLowerCase()) {
        console.log(`  Pool adapterRegistry already set to: ${registryAddr} (skip)`);
      } else {
        await (await privacyPool.setAdapterRegistry(registryAddr, nm.override())).wait();
        console.log(`  Pool adapterRegistry set to: ${registryAddr} (fee-exempt yield path)`);
      }
    }
  }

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
