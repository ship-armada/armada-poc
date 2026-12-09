// ABOUTME: Builds the BLS12-381 real-proof Foundry fixture (test-foundry/fixtures/snark/armada-transfer-1x2.json):
// ABOUTME: a 1x2 transfer witness from the armada-circuits reference, proved with the v0.1.0-bls-dev artifacts.
/**
 * Offline: no chain needed. Inputs:
 *   - armada-circuits checkout ($ARMADA_CIRCUITS_DIR, default ../armada-circuits) on feature/bls12-381,
 *     for the reference primitives (bls/js) and build/1x2/{wasm, final.zkey, vkey.json}
 *   - compiled PrivacyPool artifact (npx hardhat compile), for the exact Transaction ABI
 *
 * The bound params are a real BoundParams struct whose keccak hash (mod r) is the proof's
 * boundParamsHash, so the router-level tests can run the whole transaction through
 * PrivacyPool.verify. The proof is checked with snarkjs before the fixture is written; the Foundry
 * tests then check it against the on-chain verifier.
 *
 * Usage: npx ts-node scripts/capture/capture-bls-snark-fixture.ts
 */
import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import { formatProof, formatVKey, SnarkjsProof, SnarkjsVKey } from "../../lib/bls/eip2537";

/* eslint-disable @typescript-eslint/no-var-requires */
const snarkjs = require("snarkjs");

const ROOT = path.join(__dirname, "../..");
const CIRCUITS = process.env.ARMADA_CIRCUITS_DIR || path.join(ROOT, "..", "armada-circuits");
const OUT = path.join(ROOT, "test-foundry/fixtures/snark/armada-transfer-1x2.json");
const S = require(path.join(CIRCUITS, "bls/js/primitives")).blsSuite;

async function main() {
  const iface = new ethers.Interface(
    JSON.parse(fs.readFileSync(path.join(ROOT, "artifacts/contracts/privacy-pool/PrivacyPool.sol/PrivacyPool.json"), "utf8")).abi
  );
  const txType = iface.getFunction("verify")!.inputs[0];
  const boundParamsType = txType.components!.find((c) => c.name === "boundParams")!;
  const vkType = iface.getFunction("setVerificationKey")!.inputs[2];
  const proofType = txType.components!.find((c) => c.name === "proof")!;
  const coder = ethers.AbiCoder.defaultAbiCoder();

  // Alice spends one note; Bob gets 400_000, Alice keeps 600_000 as change.
  const seed = S.mnemonicToSeed("legal winner thank year wave sausage worth useful legal winner thank yellow", "");
  const alice = S.deriveKeys(seed, 0);
  const bob = S.deriveKeys(seed, 7);
  const tokenAddress = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
  const token = S.erc20TokenHash(tokenAddress);
  const inRandom = 0x1234n;
  const inValue = 1_000_000n;
  const leafIndex = 5;
  const leaves: bigint[] = Array.from({ length: 8 }, (_, i) => BigInt(1000 + i));
  leaves[leafIndex] = S.commitment(S.notePublicKey(alice.masterPublicKey, inRandom), token, inValue);
  const merkleRoot: bigint = S.merkleRoot(leaves);
  const outputs = [
    { npk: S.notePublicKey(bob.masterPublicKey, 0x2001n), value: 400_000n },
    { npk: S.notePublicKey(alice.masterPublicKey, 0x2002n), value: 600_000n },
  ];
  const nullifiers = [S.nullifier(alice.nullifyingKey, leafIndex)];
  const commitments = outputs.map((o) => S.commitment(o.npk, token, o.value));

  const ciphertext = (k: number) => ({
    ciphertext: [1, 2, 3, 4].map((i) => ethers.zeroPadValue(ethers.toBeHex(k * 16 + i), 32)),
    blindedSenderViewingKey: ethers.zeroPadValue(ethers.toBeHex(k * 16 + 5), 32),
    blindedReceiverViewingKey: ethers.zeroPadValue(ethers.toBeHex(k * 16 + 6), 32),
    annotationData: "0x",
    memo: "0x",
  });
  const boundParams = {
    treeNumber: 0,
    minGasPrice: 0,
    unshield: 0, // NONE
    chainID: 31337,
    adaptContract: ethers.ZeroAddress,
    adaptParams: ethers.ZeroHash,
    commitmentCiphertext: [ciphertext(1), ciphertext(2)],
  };
  const boundParamsHash: bigint = S.boundParamsHash(ethers.getBytes(coder.encode([boundParamsType], [boundParams])));

  const msg = S.spendMessage(merkleRoot, boundParamsHash, nullifiers, commitments);
  const signature = S.eddsa.signPoseidon(Buffer.from(alice.spendingPrivateKey, "hex"), msg);
  const { witness, publicSignals } = S.buildTransactWitness({
    merkleRoot,
    boundParamsHash,
    tokenHash: token,
    spendingPublicKey: alice.spendingPublicKey,
    signature,
    nullifyingKey: alice.nullifyingKey,
    inputs: [{ random: inRandom, value: inValue, leafIndex, pathElements: S.merklePath(leaves, leafIndex) }],
    outputs,
  });

  const dir = path.join(CIRCUITS, "build/1x2");
  const vkey: SnarkjsVKey = JSON.parse(fs.readFileSync(path.join(dir, "vkey.json"), "utf8"));
  const stringify = (v: unknown): unknown => (Array.isArray(v) ? v.map(stringify) : String(v));
  const input = Object.fromEntries(Object.entries(witness).map(([k, v]) => [k, stringify(v)]));
  const { proof, publicSignals: provedSignals } = (await snarkjs.groth16.fullProve(
    input,
    path.join(dir, "main_1x2_js/main_1x2.wasm"),
    path.join(dir, "final.zkey")
  )) as { proof: SnarkjsProof; publicSignals: string[] };
  if (JSON.stringify(provedSignals) !== JSON.stringify(publicSignals.map(String))) throw new Error("public signals mismatch");
  if (!(await snarkjs.groth16.verify(vkey, provedSignals, proof))) throw new Error("snarkjs rejected the proof");

  const vk = formatVKey(vkey, "QmPOC_1x2");
  const solidityProof = formatProof(proof);
  const inputs = publicSignals.map((v: bigint) => v);
  const tx = {
    proof: solidityProof,
    merkleRoot: ethers.toBeHex(merkleRoot, 32),
    nullifiers: nullifiers.map((n: bigint) => ethers.toBeHex(n, 32)),
    commitments: commitments.map((c: bigint) => ethers.toBeHex(c, 32)),
    boundParams,
    unshieldPreimage: { npk: ethers.ZeroHash, token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0 }, value: 0 },
  };
  const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
  const fixture = {
    description:
      "Real Armada Groth16/BLS12-381 proof of a 1x2 private transfer (UNSAFE dev setup), with the 1x2 verifying key in " +
      "EIP-2537 layout (beta, gamma, delta negated) and public inputs assembled as PrivacyPool.verify does. " +
      "Generated offline by scripts/capture/capture-bls-snark-fixture.ts; checked with snarkjs before writing.",
    curve: "bls12381",
    circuitsRelease: "v0.1.0-bls-dev",
    shape: "1x2",
    publicInputs: inputs.map(String),
    boundParamsHash: boundParamsHash.toString(),
    verifyingKey: json(vk),
    proof: json(solidityProof),
    encoded: coder.encode([vkType, proofType, "uint256[]"], [vk, solidityProof, inputs]), // abi.encode(VerifyingKey, SnarkProof, uint256[])
    encodedTransaction: coder.encode([txType], [tx]), // abi.encode(Transaction): the full proved transaction
  };
  fs.writeFileSync(OUT, JSON.stringify(fixture, null, 2) + "\n");
  console.log(`wrote ${OUT}`);
  if ((globalThis as { curve_bls12381?: { terminate: () => Promise<void> } }).curve_bls12381) {
    await (globalThis as unknown as { curve_bls12381: { terminate: () => Promise<void> } }).curve_bls12381.terminate();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
