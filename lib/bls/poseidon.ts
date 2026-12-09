// ABOUTME: Reference Poseidon over the BLS12-381 scalar field for tests and scripts (circomlib sponge semantics).
// ABOUTME: Parameters are a copy of armada-circuits bls/params/poseidon-bls12-381.json (sha256 pinned in tests).

/* eslint-disable @typescript-eslint/no-var-requires */
const params: {
  p: string;
  R_F: number;
  widths: Record<string, { R_P: number; C: string[]; M: string[][] }>;
} = require("./poseidon-bls12-381.json");

/** Order of the BLS12-381 scalar field. */
export const BLS12_381_FR = BigInt(params.p);

/** keccak256("Railgun") mod r: the Merkle tree's empty-leaf value (docs/BLS_PRIMITIVES.md section 7). */
export const BLS_ZERO_VALUE = 15280111851394372073240240426903849489493855120220951262838204562975454109694n;

const cache = new Map<number, { C: bigint[]; M: bigint[][] }>();
function widthParams(t: number) {
  let w = cache.get(t);
  if (!w) {
    const raw = params.widths[String(t)];
    w = { C: raw.C.map(BigInt), M: raw.M.map((row) => row.map(BigInt)) };
    cache.set(t, w);
  }
  return w;
}

const pow5 = (x: bigint, p: bigint) => {
  const x2 = (x * x) % p;
  return (((x2 * x2) % p) * x) % p;
};

/** Poseidon(inputs) = perm([0, ...inputs])[0] for 1..16 canonical field elements. */
export function poseidonBls(inputs: bigint[]): bigint {
  if (inputs.length < 1 || inputs.length > 16) throw new Error("Poseidon takes 1..16 inputs");
  const p = BLS12_381_FR;
  for (const x of inputs) if (x < 0n || x >= p) throw new Error("Poseidon input is not a canonical field element");
  const t = inputs.length + 1;
  const { C, M } = widthParams(t);
  const RF = params.R_F;
  const RP = C.length / t - RF;
  let s = [0n, ...inputs];
  for (let r = 0; r < RF + RP; r++) {
    s = s.map((v, i) => (v + C[r * t + i]) % p);
    if (r < RF / 2 || r >= RF / 2 + RP) s = s.map((v) => pow5(v, p));
    else s[0] = pow5(s[0], p);
    s = M.map((row) => row.reduce((acc, m, j) => (acc + m * s[j]) % p, 0n));
  }
  return s[0];
}

/** The subset of circomlibjs's field object the tests use (values are plain canonical bigints). */
export interface PoseidonField {
  e(x: bigint | number | string): bigint;
  toString(x: bigint): string;
  toObject(x: bigint): bigint;
}

/**
 * Drop-in for circomlibjs `buildPoseidon()` over BLS12-381: `poseidon(inputs)` plus `poseidon.F`.
 * `F.e` reduces mod r like circomlibjs; the hash itself only accepts canonical inputs.
 */
export async function buildPoseidon(): Promise<((inputs: bigint[]) => bigint) & { F: PoseidonField }> {
  const F: PoseidonField = {
    e: (x) => ((BigInt(x) % BLS12_381_FR) + BLS12_381_FR) % BLS12_381_FR,
    toString: (x) => x.toString(),
    toObject: (x) => x,
  };
  return Object.assign((inputs: bigint[]) => poseidonBls(inputs.map((x) => F.e(x))), { F });
}
