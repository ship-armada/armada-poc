// ABOUTME: Encodes snarkjs BLS12-381 Groth16 keys and proofs into the pool's EIP-2537 struct layout.
// ABOUTME: Fp -> [hi, lo] words; Fp2 -> [c0.hi, c0.lo, c1.hi, c1.lo] (no BN254 swap); VK G2 elements negated.

/** BLS12-381 base field modulus p. */
export const BLS12_381_FP =
  0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;

const TWO_256 = 1n << 256n;

export interface G1Point {
  x: [bigint, bigint];
  y: [bigint, bigint];
}

export interface G2Point {
  x: [bigint, bigint, bigint, bigint];
  y: [bigint, bigint, bigint, bigint];
}

/** A canonical base-field element as two words: [top 16 bytes, low 32 bytes]. */
export function fpWords(value: string | bigint): [bigint, bigint] {
  const v = BigInt(value);
  if (v < 0n || v >= BLS12_381_FP) throw new Error("not a canonical BLS12-381 base-field element");
  return [v / TWO_256, v % TWO_256];
}

const negFp = (v: bigint) => (v === 0n ? 0n : BLS12_381_FP - v);

/** snarkjs G1 point [x, y, "1"] (affine) → struct. */
export function g1(point: string[]): G1Point {
  if (point[2] !== "1") throw new Error("G1 point is not affine");
  return { x: fpWords(point[0]), y: fpWords(point[1]) };
}

/** snarkjs G2 point [[x.c0, x.c1], [y.c0, y.c1], ["1", "0"]] → struct, optionally negated. */
export function g2(point: string[][], negate = false): G2Point {
  if (point[2][0] !== "1" || point[2][1] !== "0") throw new Error("G2 point is not affine");
  const [x0, x1] = point[0].map(BigInt);
  const [y0, y1] = point[1].map(BigInt).map((v) => (negate ? negFp(v) : v));
  return { x: [...fpWords(x0), ...fpWords(x1)] as G2Point["x"], y: [...fpWords(y0), ...fpWords(y1)] as G2Point["y"] };
}

export interface SnarkjsVKey {
  protocol: string;
  curve: string;
  nPublic: number;
  vk_alpha_1: string[];
  vk_beta_2: string[][];
  vk_gamma_2: string[][];
  vk_delta_2: string[][];
  IC: string[][];
}

export interface SolidityVerifyingKey {
  artifactsIPFSHash: string;
  alpha1: G1Point;
  beta2Neg: G2Point;
  gamma2Neg: G2Point;
  delta2Neg: G2Point;
  ic: G1Point[];
}

export function formatVKey(vkey: SnarkjsVKey, artifactsIPFSHash: string): SolidityVerifyingKey {
  if (vkey.protocol !== "groth16" || vkey.curve !== "bls12381") {
    throw new Error(`expected a groth16/bls12381 verifying key, got ${vkey.protocol}/${vkey.curve}`);
  }
  return {
    artifactsIPFSHash,
    alpha1: g1(vkey.vk_alpha_1),
    beta2Neg: g2(vkey.vk_beta_2, true),
    gamma2Neg: g2(vkey.vk_gamma_2, true),
    delta2Neg: g2(vkey.vk_delta_2, true),
    ic: vkey.IC.map(g1),
  };
}

export interface SnarkjsProof {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
  protocol: string;
  curve: string;
}

export function formatProof(proof: SnarkjsProof): { a: G1Point; b: G2Point; c: G1Point } {
  if (proof.curve !== "bls12381") throw new Error(`expected a bls12381 proof, got ${proof.curve}`);
  return { a: g1(proof.pi_a), b: g2(proof.pi_b), c: g1(proof.pi_c) };
}
