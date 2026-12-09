// ABOUTME: Tests for the BLS12-381 demo helpers: pinned Poseidon parameters, the TS Poseidon, the Poseidon bytecode
// ABOUTME: generator (BN254 anchor + BLS regeneration) and the snarkjs → EIP-2537 encoder.
import { expect } from "chai";
import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { BLS12_381_FR, BLS_ZERO_VALUE, poseidonBls, buildPoseidon } from "../lib/bls/poseidon";
import { BLS12_381_FP, fpWords, g1, g2, formatVKey, SnarkjsVKey } from "../lib/bls/eip2537";

const ROOT = path.join(__dirname, "..");
const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");

describe("BLS12-381 demo primitives", function () {
  // WHY: the parameter file is a copy of armada-circuits bls/params/poseidon-bls12-381.json; a silent
  // edit would make on-chain and SDK hashing diverge from the circuits.
  it("Poseidon parameter file matches the armada-circuits release copy (sha256 pinned)", function () {
    const file = fs.readFileSync(path.join(ROOT, "lib/bls/poseidon-bls12-381.json"));
    expect(sha256(file)).to.equal("12d3ba86fd939605e0e81bbbb4e8039ee491bf25beb6f71524a4636c01c50c6a");
  });

  // WHY: known-answer values from armada-circuits bls/vectors/bls-vectors.json pin the TS hash
  // (used by tests and scripts) to the circuit's hash.
  it("TS Poseidon matches the reference vectors", function () {
    expect(poseidonBls([1n, 2n])).to.equal(18456658763349757341014058622209659766100673761449600566550821987295786346378n);
    expect(poseidonBls([1n, 2n, 3n])).to.equal(41091099622722973056082071867846799679887891223501702244297781245659866568853n);
    let z = BLS_ZERO_VALUE;
    for (let i = 0; i < 16; i++) z = poseidonBls([z, z]);
    expect(z).to.equal(27662565091611032673427414729247404214396337045321667972233349889869667116675n);
  });

  // WHY: the drop-in replaces circomlibjs in the integration tests; it must reduce like circomlibjs's
  // F.e but never hash a non-canonical value directly.
  it("buildPoseidon drop-in reduces with F.e; the raw hash rejects non-canonical inputs", async function () {
    const h = await buildPoseidon();
    expect(h([h.F.e(BLS12_381_FR + 1n), 2n])).to.equal(poseidonBls([1n, 2n]));
    expect(h.F.toString(5n)).to.equal("5");
    expect(() => poseidonBls([BLS12_381_FR])).to.throw(/canonical/);
  });

  // WHY: the generator must be a faithful port of circomlibjs; reproducing main's BN254 bytecode
  // byte for byte shows only the field parameters differ in the BLS12-381 build.
  it("bytecode generator reproduces main's BN254 Poseidon libraries", function () {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "poseidon-")), "bn254.json");
    execFileSync(process.execPath, [path.join(ROOT, "scripts/gen-poseidon-bytecode.mjs"), "--field", "bn254", "--out", out]);
    const b = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(sha256(b.PoseidonT3.bytecode.toLowerCase())).to.equal("33bda07139362345561cdf6010344523c2f9238932eeeafbf84c5c6a88412d31");
    expect(sha256(b.PoseidonT4.bytecode.toLowerCase())).to.equal("36898e9b8c9e0b7296816dbf0aaab61aef188dc2a0a09af71047b6c6aa589703");
  });

  // WHY: lib/poseidon_bytecode.json is what deploy scripts and tests link; it must be exactly the
  // generator's BLS12-381 output.
  it("committed lib/poseidon_bytecode.json regenerates byte-for-byte from the BLS12-381 parameters", function () {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "poseidon-")), "bls.json");
    execFileSync(process.execPath, [path.join(ROOT, "scripts/gen-poseidon-bytecode.mjs"), "--field", "bls12-381", "--out", out]);
    expect(fs.readFileSync(out, "utf8")).to.equal(fs.readFileSync(path.join(ROOT, "lib/poseidon_bytecode.json"), "utf8"));
  });

  // WHY: EIP-2537 rejects non-canonical coordinates; the encoder must refuse them up front and split
  // canonical ones into [hi, lo] with hi < 2^128.
  it("fpWords splits canonical base-field elements and rejects non-canonical ones", function () {
    const v = BLS12_381_FP - 1n;
    const [hi, lo] = fpWords(v);
    expect(hi < 1n << 128n).to.equal(true);
    expect((hi << 256n) + lo).to.equal(v);
    expect(() => fpWords(BLS12_381_FP)).to.throw(/canonical/);
  });

  // WHY: the verifier relies on the key's G2 elements being negated; negation of y must be p - y
  // per coordinate (c0 and c1), with x untouched and c0 before c1.
  it("g2 negation and ordering", function () {
    const pt = [["11", "22"], ["33", "44"], ["1", "0"]];
    const plain = g2(pt);
    const neg = g2(pt, true);
    expect(plain.x).to.deep.equal([0n, 11n, 0n, 22n]);
    expect(neg.x).to.deep.equal(plain.x);
    const words = (w: bigint[]) => (w[0] << 256n) + w[1];
    expect(words(neg.y.slice(0, 2)) + 33n).to.equal(BLS12_381_FP);
    expect(words(neg.y.slice(2, 4)) + 44n).to.equal(BLS12_381_FP);
    expect(() => g1(["1", "2", "0"])).to.throw(/affine/);
  });

  // WHY: a BN254 key loaded into the BLS12-381 pool would never verify; refuse it loudly.
  it("formatVKey refuses non-BLS12-381 keys", function () {
    const bn = { protocol: "groth16", curve: "bn128", nPublic: 1, vk_alpha_1: [], vk_beta_2: [], vk_gamma_2: [], vk_delta_2: [], IC: [] } as unknown as SnarkjsVKey;
    expect(() => formatVKey(bn, "x")).to.throw(/bls12381/);
  });
});
