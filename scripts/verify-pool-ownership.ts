// ABOUTME: Checks that the governance timelock owns the PrivacyPool, and warns while the deployer can
// ABOUTME: can still act for that timelock (proposer and executor) or the handoff is pending.
import { ethers } from "hardhat";

type Check = { check: string; status: "PASS" | "WARN" | "FAIL"; detail: string };

const CHECK = "Pool owned by governance timelock";

/**
 * The deploy hands ownership over with the two-step transfer (transferOwnership, then the
 * timelock's acceptOwnership). A pending handoff WARNs (governance must still accept). Ownership by
 * the timelock WARNs while the deployer holds PROPOSER_ROLE and can execute (its own EXECUTOR_ROLE,
 * or an open executor role): the deployer can then still run any owner action after the timelock
 * delay. Any other owner FAILs.
 */
export async function poolOwnershipCheck(
  poolAddress: string,
  timelockAddress: string,
  deployer: string,
): Promise<Check> {
  const pool = await ethers.getContractAt("PrivacyPool", poolAddress);
  const timelockAddr = timelockAddress.toLowerCase();
  const owner = (await pool.owner()).toLowerCase();
  const pendingOwner = (await pool.pendingOwner()).toLowerCase();

  if (owner === timelockAddr && pendingOwner === ethers.ZeroAddress) {
    const timelock = await ethers.getContractAt("TimelockController", timelockAddress);
    const executorRole = await timelock.EXECUTOR_ROLE();
    const canPropose = await timelock.hasRole(await timelock.PROPOSER_ROLE(), deployer);
    // OpenZeppelin's TimelockController lets anyone execute when EXECUTOR_ROLE is granted to address(0).
    const canExecute = await timelock.hasRole(executorRole, deployer) ||
      await timelock.hasRole(executorRole, ethers.ZeroAddress);
    if (canPropose && canExecute) {
      return { check: CHECK, status: "WARN",
        detail: `The deployer (${deployer}) still holds PROPOSER_ROLE and can execute (EXECUTOR_ROLE) on ` +
          "the timelock, so it can still run any owner action after the timelock delay" };
    }
    return { check: CHECK, status: "PASS", detail: "" };
  }
  if (pendingOwner === timelockAddr) {
    return { check: CHECK, status: "WARN",
      detail: `Owner is ${owner}; pending owner is the timelock (governance must execute acceptOwnership())` };
  }
  return { check: CHECK, status: "FAIL",
    detail: `Owner is ${owner}, pending owner ${pendingOwner}; expected ${timelockAddr}` };
}
