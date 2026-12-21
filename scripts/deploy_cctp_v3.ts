// ABOUTME: Deploys the local mock USDC (MockUSDCV2) and records it in the CCTP manifest, which is
// ABOUTME: where the pool, faucet, and crowdfund deploys read the USDC address from.
/**
 * Deploy mock USDC (local mode)
 *
 * Deploys MockUSDCV2 (a simple ERC20 with mint/burn and a minter list) and writes it to the
 * chain's CCTP manifest under contracts.usdc. The manifest keeps its CCTP name because Sepolia
 * and mainnet record Circle's real USDC in the same file (deploy_cctp_sepolia.ts).
 *
 * Usage:
 *   npx hardhat run scripts/deploy_cctp_v3.ts --network hub
 */

import { ethers } from "hardhat";
import {
  getChainRole,
  getChainByRole,
  getAllChains,
  getCCTPDeploymentFile,
  type ChainRole,
} from "../config/networks";
import { createNonceManager, saveDeployment } from "./deploy-utils";

interface DeploymentInfo {
  chainId: number;
  domain: number;
  deployer: string;
  cctpMode: "mock";
  contracts: {
    usdc: string;
  };
  timestamp: string;
}

async function deployCCTP(role: ChainRole): Promise<DeploymentInfo> {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const chain = getChainByRole(role);
  const domain = chain.cctpDomain;
  const nm = await createNonceManager(deployer);

  console.log(`=== Deploying mock USDC to ${chain.name} ===`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Chain ID: ${chainId}`);
  console.log(`Domain ID: ${domain}`);
  console.log("");

  // 1. Deploy MockUSDCV2
  console.log("1. Deploying MockUSDCV2...");
  const MockUSDCV2 = await ethers.getContractFactory("MockUSDCV2");
  const usdc = await MockUSDCV2.deploy("Mock USDC", "USDC", nm.override());
  await usdc.deploymentTransaction()!.wait();
  const usdcAddress = await usdc.getAddress();
  console.log(`   USDC: ${usdcAddress}`);

  const deployment: DeploymentInfo = {
    chainId,
    domain,
    deployer: deployer.address,
    cctpMode: "mock",
    contracts: {
      usdc: usdcAddress,
    },
    timestamp: new Date().toISOString(),
  };

  return deployment;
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

  const deployment = await deployCCTP(role);
  const filename = getCCTPDeploymentFile(role);

  saveDeployment(filename, deployment);
  console.log(`\n=== Deployment Complete ===`);
  console.log(`Saved to: deployments/${filename}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
