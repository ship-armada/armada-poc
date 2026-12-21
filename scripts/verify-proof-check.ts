// ABOUTME: Checks that a deployed PrivacyPool really verifies SNARK proofs: it is not the test-only
// ABOUTME: bypass, and its verify() rejects an all-zero proof for a shape that has a verification key.
import { ethers } from "hardhat";
import { TESTING_ARTIFACT_CONFIGS, type ArtifactConfig } from "../lib/artifacts";

type Check = { check: string; status: "PASS" | "WARN" | "FAIL"; detail: string };

const CHECK = "Proof verification enforced";

/** Selector of `PrivacyPoolProofBypass.skipProofVerification()`; PrivacyPool has no such function. */
const BYPASS_FLAG_SELECTOR = ethers.id("skipProofVerification()").slice(0, 10);

/**
 * The pool has no verification switch (#633); proofs can only be skipped by the test-only
 * `PrivacyPoolProofBypass`, whose owner can turn skipping on at any time. The check therefore
 * makes two probes:
 *
 * 1. Contract identity: `skipProofVerification()` must not answer. PrivacyPool has neither that
 *    function nor a fallback, so the call reverts; the bypass answers even while skipping is off,
 *    when its verify() behaves exactly like the production pool's.
 * 2. Behaviour: `verify()` with an all-zero proof must return false. The zero points are the point
 *    at infinity, so the pairing reduces to e(alpha, beta) * e(vkX, gamma), which is never 1 for a
 *    real key. It is probed against the first shape in `shapes` that has a verification key,
 *    since `verify()` reverts for a shape without one.
 */
export async function proofEnforcementCheck(
  poolAddress: string,
  shapes: ArtifactConfig[] = TESTING_ARTIFACT_CONFIGS,
): Promise<Check> {
  const pool = await ethers.getContractAt("PrivacyPool", poolAddress);

  if (await answersBypassFlag(poolAddress)) {
    return { check: CHECK, status: "FAIL",
      detail: "the pool answers skipProofVerification(): the test-only PrivacyPoolProofBypass is deployed" };
  }

  const probe = await firstLoadedShape(pool, shapes);
  if (!probe) {
    return { check: CHECK, status: "FAIL", detail: "No verification key loaded to probe verify() with" };
  }
  const { nullifiers, commitments } = probe;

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
        detail: `verify() accepted an all-zero ${shape} proof: proofs are not enforced` }
      : { check: CHECK, status: "PASS", detail: `all-zero ${shape} proof rejected` };
  } catch (error: any) {
    return { check: CHECK, status: "FAIL",
      detail: `verify() reverted for shape ${shape}: ${error?.reason ?? error?.shortMessage ?? String(error)}` };
  }
}

/** True if the contract returns data for `skipProofVerification()`, which only the bypass has. */
async function answersBypassFlag(poolAddress: string): Promise<boolean> {
  try {
    const data = await ethers.provider.call({ to: poolAddress, data: BYPASS_FLAG_SELECTOR });
    return data !== "0x";
  } catch {
    return false;
  }
}

/** The first shape whose verification key is set, or undefined if none is. */
async function firstLoadedShape(pool: any, shapes: ArtifactConfig[]): Promise<ArtifactConfig | undefined> {
  for (const shape of shapes) {
    try {
      const vk = await pool.getVerificationKey(shape.nullifiers, shape.commitments);
      if (vk.alpha1.x !== 0n) return shape;
    } catch {
      // An unreadable key is treated as not loaded; the caller reports the shapes separately.
    }
  }
  return undefined;
}
