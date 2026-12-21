// ABOUTME: Deploys GaslessShieldWrapper on the hub and appends its address to the hub
// ABOUTME: privacy-pool deployment manifest.

/**
 * Deploy Gasless Shield Wrapper
 *
 * Phase C of the relayer-mediation plan: deploys the permissionless permit-based gasless wrapper
 * that backs `shield` for users who hold only USDC.
 *
 *   GaslessShieldWrapper → calls PrivacyPool.shield(...)
 *
 * The wrapper is permissionless: submission is open to any relayer and the fee is paid as a
 * shielded note bound in the user's EIP-712 intent, so there is no stored `relayer` address and no
 * `setRelayer` rotation step — the constructor takes only (usdc, pool).
 *
 * Prerequisites:
 *   - hub privacy-pool deployment manifest (deploy_privacy_pool.ts ran first)
 *
 * Usage (local):
 *   npx hardhat run scripts/deploy_gasless_wrapper.ts --network hub
 *
 * Usage (sepolia):
 *   npx hardhat run scripts/deploy_gasless_wrapper.ts --network sepoliaHub
 *
 * Idempotency:
 *   By default the script SKIPS deployment when the manifest already records a wrapper address
 *   that is alive on-chain (`getCode != "0x"`), so re-running after a partial setup failure is safe. The skip is silent-success at exit code 0 so
 *   `npm run setup` orchestration doesn't abort.
 *
 *   Pass `FORCE_REDEPLOY=1` (env var) to override and deploy a fresh wrapper unconditionally —
 *   only useful when intentionally rotating the wrapper itself. Note that a forced redeploy
 *   strands USDC permits + intents the user has already signed against the old address.
 */

import { ethers } from "hardhat";
import {
  getNetworkConfig,
  getChainRole,
  getAllChains,
  getPrivacyPoolDeploymentFile,
} from "../config/networks";
import { createNonceManager, loadDeployment, saveDeployment } from "./deploy-utils";

async function deployHubWrapper(): Promise<void> {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const config = getNetworkConfig();
  const nm = await createNonceManager(deployer);

  const ppFilename = getPrivacyPoolDeploymentFile("hub");
  const ppDeployment = loadDeployment(ppFilename);
  if (!ppDeployment) {
    throw new Error(
      `Privacy pool deployment not found (${ppFilename}). Run deploy_privacy_pool.ts first.`,
    );
  }

  const usdcAddress = ppDeployment.cctp?.usdc;
  if (!usdcAddress) {
    throw new Error(
      `Privacy pool manifest at ${ppFilename} is missing cctp.usdc — cannot deploy wrapper.`,
    );
  }

  const poolAddress = ppDeployment.contracts?.privacyPool;
  if (!poolAddress) {
    throw new Error(
      `Privacy pool manifest at ${ppFilename} is missing contracts.privacyPool.`,
    );
  }

  const contractName = "GaslessShieldWrapper";
  const manifestKey = "gaslessShieldWrapper";

  console.log(`=== Deploying ${contractName} ===`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Chain ID: ${chainId}`);
  console.log(`Environment: ${config.env}`);
  console.log(`USDC:           ${usdcAddress}`);
  console.log(`Pool:           ${poolAddress}`);
  console.log("");

  // Idempotency: short-circuit when the manifest already records an address whose contract is
  // alive on-chain. Two-step check (manifest THEN bytecode) handles both "manifest stale, chain
  // wiped" (local Anvil restart) and "deploy partway through, address recorded, contract gone"
  // (RPC failure between deploy success and saveDeployment) cases — we redeploy when the chain
  // says the address is dead, regardless of what the manifest claims.
  const forceRedeploy = process.env.FORCE_REDEPLOY === "1";
  const existing = ppDeployment.contracts?.[manifestKey];
  if (existing && !forceRedeploy) {
    const code = await ethers.provider.getCode(existing);
    if (code !== "0x") {
      console.log(`${contractName} already deployed at ${existing} (manifest + on-chain code).`);
      console.log(`Skipping. Set FORCE_REDEPLOY=1 to deploy a fresh wrapper.`);
      return;
    }
    console.log(
      `${manifestKey} is recorded as ${existing} in the manifest but no contract code exists ` +
        `on-chain (chain wiped, or the prior deploy never landed). Redeploying.`,
    );
  } else if (existing && forceRedeploy) {
    console.log(
      `FORCE_REDEPLOY=1 — overwriting existing ${manifestKey} (${existing}) with a fresh ` +
        `deployment. Permits signed against the old address will be stranded.`,
    );
  }

  const Wrapper = await ethers.getContractFactory(contractName);
  const wrapper = await Wrapper.deploy(
    usdcAddress,
    poolAddress,
    nm.override(),
  );
  await wrapper.deploymentTransaction()!.wait();
  const wrapperAddress = await wrapper.getAddress();
  console.log(`${contractName}: ${wrapperAddress}`);

  // Append to the privacy-pool manifest. The wrapper logically belongs with the pool it wraps —
  // co-locating means the frontend reads one file to discover the permit-gasless infrastructure.
  ppDeployment.contracts = {
    ...ppDeployment.contracts,
    [manifestKey]: wrapperAddress,
  };
  // Bump the manifest timestamp so a downstream consumer can tell the file changed.
  ppDeployment.timestamp = new Date().toISOString();
  saveDeployment(ppFilename, ppDeployment);

  console.log(`\n=== ${contractName} Deployment Complete ===`);
  console.log(`Manifest updated: deployments/${ppFilename}`);
}

async function main() {
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);

  const role = getChainRole(chainId);
  if (!role) {
    console.error(`Unknown chain ID: ${chainId}`);
    console.error(
      `Configured chains: ${getAllChains().map((c) => `${c.role}=${c.chainId}`).join(", ")}`,
    );
    process.exit(1);
  }

  if (role !== "hub") {
    console.error(`The gasless shield wrapper deploys to the hub only (chain ${chainId} is ${role})`);
    process.exit(1);
  }
  await deployHubWrapper();
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
