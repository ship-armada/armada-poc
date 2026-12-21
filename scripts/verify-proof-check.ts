// ABOUTME: Checks that a deployed PrivacyPool really verifies SNARK proofs, by calling verify()
// ABOUTME: with an all-zero proof: the production pool rejects it, the test-only bypass accepts it.
import { ethers } from "hardhat";

type Check = { check: string; status: "PASS" | "WARN" | "FAIL"; detail: string };

const CHECK = "Proof verification enforced";

/**
 * The pool has no verification switch (#633); proofs can only be skipped by the test-only
 * `PrivacyPoolProofBypass`. Reading a flag cannot prove which contract is deployed, so this calls
 * `verify()` with an all-zero proof of the given shape. The zero points are the point at
 * infinity, so the pairing reduces to e(alpha, beta) * e(vkX, gamma), which is never 1 for a real
 * key: a pool that verifies returns false, one that skips verification returns true. The shape
 * must have a verification key; otherwise `verify()` reverts and the row fails.
 */
export async function proofEnforcementCheck(
  poolAddress: string,
  nullifiers: number,
  commitments: number,
): Promise<Check> {
  const pool = await ethers.getContractAt("PrivacyPool", poolAddress);
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const zeroG1 = { x: 0n, y: 0n };
  const zeroFp2: [bigint, bigint] = [0n, 0n];
  const junk = {
    proof: { a: zeroG1, b: { x: zeroFp2, y: zeroFp2 }, c: zeroG1 },
    merkleRoot: ethers.ZeroHash,
    nullifiers: Array(nullifiers).fill(ethers.ZeroHash),
    commitments: Array(commitments).fill(ethers.ZeroHash),
    boundParams: {
      treeNumber: 0, minGasPrice: 0, unshield: 0, chainID: chainId,
      adaptContract: ethers.ZeroAddress, adaptParams: ethers.ZeroHash, commitmentCiphertext: [],
    },
    unshieldPreimage: {
      npk: ethers.ZeroHash,
      token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0n },
      value: 0n,
    },
  };

  const shape = `${nullifiers}x${commitments}`;
  try {
    const accepted: boolean = await pool.verify.staticCall(junk);
    return accepted
      ? { check: CHECK, status: "FAIL",
        detail: `verify() accepted an all-zero ${shape} proof: proofs are not enforced (is the test-only PrivacyPoolProofBypass deployed?)` }
      : { check: CHECK, status: "PASS", detail: `all-zero ${shape} proof rejected` };
  } catch (error: any) {
    return { check: CHECK, status: "FAIL",
      detail: `verify() reverted for shape ${shape}: ${error?.reason ?? error?.shortMessage ?? String(error)}` };
  }
}
