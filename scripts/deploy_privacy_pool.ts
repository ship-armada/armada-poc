// ABOUTME: Deploys the PrivacyPool router and its four modules to the hub chain, initializes it,
// ABOUTME: loads verification keys, sets the shield fee, and writes the privacy-pool hub manifest.
/**
 * Deploy Privacy Pool Modular Architecture
 *
 * This script deploys the modular privacy pool system on the hub chain:
 *   - PrivacyPool (router)
 *   - MerkleModule, VerifierModule, ShieldModule, TransactModule
 *
 * Prerequisites:
 *   - USDC recorded in the hub CCTP manifest (deploy_cctp_v3.ts locally, deploy_cctp_sepolia.ts on Sepolia)
 *
 * Usage (local):
 *   npx hardhat run scripts/deploy_privacy_pool.ts --network hub
 *
 * Usage (sepolia):
 *   npx hardhat run scripts/deploy_privacy_pool.ts --network sepoliaHub
 */

import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import {
  getNetworkConfig,
  getChainRole,
  getAllChains,
  getCCTPDeploymentFile,
  getGovernanceDeploymentFile,
  getPrivacyPoolDeploymentFile,
  isLocal,
} from "../config/networks";
import { createNonceManager, loadDeployment, saveDeployment, timelockCall } from "./deploy-utils";

// Load Poseidon bytecode for library deployment
const poseidonBytecode = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "lib", "poseidon_bytecode.json"), "utf-8")
);

interface HubDeploymentInfo {
  chainId: number;
  deployer: string;
  contracts: {
    privacyPool: string;
    merkleModule: string;
    verifierModule: string;
    shieldModule: string;
    transactModule: string;
  };
  cctp: {
    usdc: string;
  };
  /** Block number the PrivacyPool router contract was deployed at. Used by the
   *  armada-interface to bound the Railgun engine's initial Shield/Transact/Unshield
   *  event scan — without it the engine starts from block 0 and burns through ~10M
   *  unnecessary getLogs calls on public RPCs. */
  deployBlock: number;
  timestamp: string;
}

async function deployHub(): Promise<HubDeploymentInfo> {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const config = getNetworkConfig();
  const nm = await createNonceManager(deployer);

  console.log("=== Deploying Privacy Pool Modules to Hub Chain ===");
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Chain ID: ${chainId}`);
  console.log(`Environment: ${config.env}`);
  console.log("");

  // Load the USDC address from the hub CCTP manifest
  const cctpFilename = getCCTPDeploymentFile("hub");
  const cctpDeployment = loadDeployment(cctpFilename);
  if (!cctpDeployment) {
    throw new Error(`CCTP deployment not found (${cctpFilename}). Run deploy_cctp first.`);
  }

  const usdcAddress = cctpDeployment.contracts.usdc;
  console.log(`USDC: ${usdcAddress}`);
  console.log("");

  // 1. Deploy Poseidon libraries
  console.log("1. Deploying Poseidon libraries...");
  const poseidonT3Tx = await deployer.sendTransaction({
    data: poseidonBytecode.PoseidonT3.bytecode,
    ...nm.override(),
  });
  const poseidonT3Receipt = await poseidonT3Tx.wait();
  const poseidonT3Address = poseidonT3Receipt!.contractAddress!;
  console.log(`   PoseidonT3: ${poseidonT3Address}`);

  const poseidonT4Tx = await deployer.sendTransaction({
    data: poseidonBytecode.PoseidonT4.bytecode,
    ...nm.override(),
  });
  const poseidonT4Receipt = await poseidonT4Tx.wait();
  const poseidonT4Address = poseidonT4Receipt!.contractAddress!;
  console.log(`   PoseidonT4: ${poseidonT4Address}`);

  // 2. Deploy MerkleModule (requires PoseidonT3)
  console.log("\n2. Deploying MerkleModule...");
  const MerkleModule = await ethers.getContractFactory("MerkleModule", {
    libraries: { PoseidonT3: poseidonT3Address },
  });
  const merkleModule = await MerkleModule.deploy(nm.override());
  await merkleModule.deploymentTransaction()!.wait();
  const merkleModuleAddress = await merkleModule.getAddress();
  console.log(`   MerkleModule: ${merkleModuleAddress}`);

  // 3. Deploy VerifierModule
  console.log("\n3. Deploying VerifierModule...");
  const VerifierModule = await ethers.getContractFactory("VerifierModule");
  const verifierModule = await VerifierModule.deploy(nm.override());
  await verifierModule.deploymentTransaction()!.wait();
  const verifierModuleAddress = await verifierModule.getAddress();
  console.log(`   VerifierModule: ${verifierModuleAddress}`);

  // 4. Deploy ShieldModule (requires PoseidonT4)
  console.log("\n4. Deploying ShieldModule...");
  const ShieldModule = await ethers.getContractFactory("ShieldModule", {
    libraries: { PoseidonT4: poseidonT4Address },
  });
  const shieldModule = await ShieldModule.deploy(nm.override());
  await shieldModule.deploymentTransaction()!.wait();
  const shieldModuleAddress = await shieldModule.getAddress();
  console.log(`   ShieldModule: ${shieldModuleAddress}`);

  // 5. Deploy TransactModule (requires PoseidonT4)
  console.log("\n5. Deploying TransactModule...");
  const TransactModule = await ethers.getContractFactory("TransactModule", {
    libraries: { PoseidonT4: poseidonT4Address },
  });
  const transactModule = await TransactModule.deploy(nm.override());
  await transactModule.deploymentTransaction()!.wait();
  const transactModuleAddress = await transactModule.getAddress();
  console.log(`   TransactModule: ${transactModuleAddress}`);

  // 6. Deploy PrivacyPool (router)
  console.log("\n6. Deploying PrivacyPool (router)...");
  const PrivacyPool = await ethers.getContractFactory("PrivacyPool");
  const privacyPool = await PrivacyPool.deploy(nm.override());
  const privacyPoolReceipt = await privacyPool.deploymentTransaction()!.wait();
  const privacyPoolAddress = await privacyPool.getAddress();
  // Capture for the manifest — interface uses this to bound initial event scan.
  const privacyPoolDeployBlock = privacyPoolReceipt!.blockNumber;
  console.log(`   PrivacyPool: ${privacyPoolAddress} (block ${privacyPoolDeployBlock})`);

  // 7. Resolve treasury address and initialize PrivacyPool
  // Priority: env var > governance manifest (ArmadaTreasuryGov) > deployer (local only).
  // The env var override is refused on mainnet by getNetworkConfig().
  console.log("\n7. Initializing PrivacyPool...");
  const govDeployment = loadDeployment(getGovernanceDeploymentFile());
  let treasuryAddress: string;
  if (config.treasuryAddress) {
    treasuryAddress = config.treasuryAddress;
    console.log("   Using TREASURY_ADDRESS from env");
  } else if (govDeployment?.contracts?.treasury) {
    treasuryAddress = govDeployment.contracts.treasury;
    console.log("   Using ArmadaTreasuryGov from governance deployment");
  } else if (isLocal()) {
    treasuryAddress = deployer.address;
    console.log("   Warning: no treasury configured, using deployer as treasury (local only)");
  } else {
    throw new Error(
      "No treasury address available. Deploy governance first, or set TREASURY_ADDRESS in env. " +
      "The privacy pool treasury is immutable after initialization."
    );
  }
  console.log("   Treasury: " + treasuryAddress);

  const initTx = await privacyPool.initialize(
    shieldModuleAddress,
    transactModuleAddress,
    merkleModuleAddress,
    verifierModuleAddress,
    usdcAddress,
    // The deployer owns the pool only until step 11 hands it to the governance timelock: the
    // verification keys and shield fee below are owner-only and are set first.
    deployer.address,
    treasuryAddress,
    nm.override()
  );
  await initTx.wait();
  console.log("   PrivacyPool initialized (treasury immutable)");

  // 8. Load verification keys for SNARK proof verification.
  // Thread the nonce manager through so its N on-chain txs keep the counter in sync —
  // omitting this leaves the manager N nonces behind once the load returns and the next
  // override(...) call ends up with a stale nonce.
  console.log("\n8. Loading verification keys...");
  const { loadVerificationKeys, TESTING_ARTIFACT_CONFIGS } = await import("../lib/artifacts");
  await loadVerificationKeys(privacyPool, TESTING_ARTIFACT_CONFIGS, true, () => nm.override());

  // 9. SNARK verification enabled
  console.log("\n9. SNARK verification enabled (testing mode disabled)");

  // 10. Configure shield fee
  console.log("\n10. Configuring shield fee...");
  await (await privacyPool.setShieldFee(50, nm.override())).wait();
  console.log("   Shield fee: 50 bps (0.50%)");

  const deployment: HubDeploymentInfo = {
    chainId,
    deployer: deployer.address,
    contracts: {
      privacyPool: privacyPoolAddress,
      merkleModule: merkleModuleAddress,
      verifierModule: verifierModuleAddress,
      shieldModule: shieldModuleAddress,
      transactModule: transactModuleAddress,
    },
    cctp: {
      usdc: usdcAddress,
    },
    deployBlock: privacyPoolDeployBlock,
    timestamp: new Date().toISOString(),
  };

  const filename = getPrivacyPoolDeploymentFile("hub");
  saveDeployment(filename, deployment);

  // 11. Hand ownership to the governance timelock (two-step transfer, #349). Runs after the
  // manifest is saved so a failed acceptance never loses the deployed addresses.
  console.log("\n11. Handing pool ownership to the governance timelock...");
  await handOwnershipToTimelock(privacyPoolAddress, govDeployment?.contracts?.timelockController, nm);

  console.log("\n=== Hub Privacy Pool Deployment Complete ===");
  console.log(`Deployment saved to: deployments/${filename}`);

  return deployment;
}

/**
 * Proposes the governance timelock as the pool's owner, then accepts as the timelock where the
 * deployer can act for it: locally via Anvil impersonation, or on a testnet while the deployer
 * still holds PROPOSER_ROLE + EXECUTOR_ROLE (timelockCall). Otherwise (mainnet, or a hardened run
 * that renounced those roles) the transfer stays pending and governance must execute
 * `acceptOwnership()` on the pool. Without a governance deploy, only a local pool may keep the
 * deployer as owner.
 */
async function handOwnershipToTimelock(
  poolAddress: string,
  timelockAddress: string | undefined,
  nm: Awaited<ReturnType<typeof createNonceManager>>,
): Promise<void> {
  if (!timelockAddress) {
    if (isLocal()) {
      console.log("   Warning: no governance deployment; the deployer stays owner (local only)");
      return;
    }
    throw new Error("No governance timelock found. Deploy governance first: the timelock must own the pool.");
  }

  const privacyPool = await ethers.getContractAt("PrivacyPool", poolAddress);
  if ((await privacyPool.owner()).toLowerCase() === timelockAddress.toLowerCase()) {
    console.log(`   Already owned by the timelock (${timelockAddress})`);
    return;
  }
  if ((await privacyPool.pendingOwner()).toLowerCase() !== timelockAddress.toLowerCase()) {
    await (await privacyPool.transferOwnership(timelockAddress, nm.override())).wait();
  }
  console.log(`   Pending owner: ${timelockAddress}`);

  const [deployer] = await ethers.getSigners();
  const timelock = await ethers.getContractAt("TimelockController", timelockAddress);
  const canActForTimelock = isLocal() || (
    await timelock.hasRole(await timelock.PROPOSER_ROLE(), deployer.address) &&
    await timelock.hasRole(await timelock.EXECUTOR_ROLE(), deployer.address)
  );
  if (!canActForTimelock) {
    console.log("   The deployer cannot act for the timelock: governance must execute");
    console.log(`   acceptOwnership() on ${poolAddress} to complete the handoff.`);
    return;
  }
  const calldata = privacyPool.interface.encodeFunctionData("acceptOwnership");
  await timelockCall(timelockAddress, poolAddress, calldata, "PrivacyPool.acceptOwnership()", nm);
  console.log(`   Owner: ${await privacyPool.owner()}`);
}

async function main() {
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);

  const role = getChainRole(chainId);
  if (!role) {
    console.error(`Unknown chain ID: ${chainId}`);
    console.error(`Configured chains: ${getAllChains().map((c) => `${c.role}=${c.chainId}`).join(", ")}`);
    process.exit(1);
  }

  if (role !== "hub") {
    console.error(`The privacy pool deploys to the hub only (chain ${chainId} is ${role})`);
    process.exit(1);
  }
  await deployHub();
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
