// ABOUTME: Pool-ownership helpers shared by the pool deploy, the vkey scripts and verify: treasury
// ABOUTME: resolution, the off-local timelock precondition, and routing owner-only calls to the owner.
import { ethers } from "hardhat";
import type { TimelockExecutor } from "./initial-steward";

export type PoolTreasury = { address: string; source: "TREASURY_ADDRESS" | "ArmadaTreasuryGov" | "deployer" };

/**
 * The pool's treasury, in priority order: the TREASURY_ADDRESS override (refused on mainnet by
 * getNetworkConfig()), the governance treasury, then the deployer (local only). The treasury is
 * immutable after initialize, so a remote deploy with neither override nor governance throws.
 */
export function resolvePoolTreasury(opts: {
  envTreasury?: string;
  govTreasury?: string;
  deployer: string;
  local: boolean;
}): PoolTreasury {
  if (opts.envTreasury) return { address: opts.envTreasury, source: "TREASURY_ADDRESS" };
  if (opts.govTreasury) return { address: opts.govTreasury, source: "ArmadaTreasuryGov" };
  if (opts.local) return { address: opts.deployer, source: "deployer" };
  throw new Error(
    "No treasury address available. Deploy governance first, or set TREASURY_ADDRESS in env. " +
    "The privacy pool treasury is immutable after initialization."
  );
}

/**
 * Off-local, the governance timelock must own the pool, so a deploy without one must stop before
 * its first transaction. Only a local pool may stay with the deployer.
 */
export function requirePoolTimelock(timelockAddress: string | undefined, local: boolean): void {
  if (!timelockAddress && !local) {
    throw new Error("No governance timelock found. Deploy governance first: the timelock must own the pool.");
  }
}

/**
 * Sends an owner-only pool call as whoever owns the pool: directly when the signer owns it, through
 * `asTimelock` when the governance timelock owns it (the deploy hands ownership to the timelock).
 * Any other owner is one this script cannot act for, so it throws naming the owner.
 */
export async function sendAsPoolOwner(
  poolAddress: string,
  calldata: string,
  description: string,
  opts: {
    timelock: string | undefined;
    asTimelock: TimelockExecutor;
    txOverrides?: () => Record<string, unknown>;
  },
): Promise<void> {
  const pool = await ethers.getContractAt("PrivacyPool", poolAddress);
  const [signer] = await ethers.getSigners();
  const owner = (await pool.owner()).toLowerCase();

  if (owner === signer.address.toLowerCase()) {
    const tx = await signer.sendTransaction({ to: poolAddress, data: calldata, ...(opts.txOverrides?.() ?? {}) });
    await tx.wait();
    return;
  }
  if (opts.timelock && owner === opts.timelock.toLowerCase()) {
    await opts.asTimelock(poolAddress, calldata, description);
    return;
  }
  throw new Error(
    `${description}: the pool is owned by ${owner}, which is neither the signer (${signer.address}) ` +
    `nor the governance timelock (${opts.timelock ?? "none in the governance manifest"}). ` +
    "Submit the call through the owner."
  );
}
