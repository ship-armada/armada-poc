// ABOUTME: Generates EVM bytecode for the PoseidonT3/T4 libraries (circomlibjs createCode, parameterised by field).
// ABOUTME: `--field bls12-381` writes the BLS12-381 libraries; `--field bn254` must reproduce main's lib/poseidon_bytecode.json.
//
// Usage: node scripts/gen-poseidon-bytecode.mjs --field bls12-381|bn254 [--out lib/poseidon_bytecode.json]
//
// Port of circomlibjs/src/poseidon_gencontract.js (Jordi Baylina, GPL-3.0) with the modulus, round
// constants, MDS matrices and partial-round counts taken as inputs instead of BN254 constants. The EVM
// assembler is scripts/lib/evmasm.mjs, a port of circomlibjs's evmasm.js (LGPL-3.0).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { keccak256, toUtf8Bytes } from "ethers";
import Contract from "./lib/evmasm.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// circomlibjs does not export its src/ files, so they are read from the installed package directory.
const circomlibDir = path.join(ROOT, "node_modules/circomlibjs");

function loadField(name) {
  if (name === "bls12-381") {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, "lib/bls/poseidon-bls12-381.json"), "utf8"));
    const widths = {};
    for (const [t, w] of Object.entries(p.widths)) widths[t] = { RP: w.R_P, C: w.C.map(BigInt), M: w.M.map((r) => r.map(BigInt)) };
    return { q: BigInt(p.p), widths };
  }
  if (name === "bn254") {
    const c = JSON.parse(fs.readFileSync(path.join(circomlibDir, "src/poseidon_constants.json"), "utf8"));
    const RP = [56, 57, 56, 60, 60, 63, 64, 63, 60, 66, 60, 65, 70, 60, 64, 68];
    const widths = {};
    for (let t = 2; t <= 17; t++) widths[t] = { RP: RP[t - 2], C: c.C[t - 2].map(BigInt), M: c.M[t - 2].map((r) => r.map(BigInt)) };
    return { q: 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n, widths };
  }
  throw new Error(`unknown field ${name}`);
}

const toHex256 = (a) => "0x" + a.toString(16).padStart(64, "0");

function createCode(field, nInputs) {
  const t = nInputs + 1;
  const { RP: nRoundsP, C: K, M } = field.widths[t];
  const nRoundsF = 8;
  const C = new Contract();

  function saveM() {
    for (let i = 0; i < t; i++) {
      for (let j = 0; j < t; j++) {
        C.push(toHex256(M[i][j]));
        C.push((1 + i * t + j) * 32);
        C.mstore();
      }
    }
  }
  function ark(r) {
    for (let i = 0; i < t; i++) {
      C.dup(t);
      C.push(toHex256(K[r * t + i]));
      C.dup(2 + i);
      C.addmod();
      C.swap(1 + i);
      C.pop();
    }
  }
  function sigma(p) {
    C.dup(t);
    C.dup(1 + p);
    C.dup(1);
    C.dup(0);
    C.dup(2);
    C.dup(0);
    C.mulmod();
    C.dup(0);
    C.mulmod();
    C.mulmod();
    C.swap(1 + p);
    C.pop();
  }
  function mix() {
    C.label("mix");
    for (let i = 0; i < t; i++) {
      for (let j = 0; j < t; j++) {
        if (j == 0) {
          C.dup(i + t);
          C.push((1 + i * t + j) * 32);
          C.mload();
          C.dup(2 + i + j);
          C.mulmod();
        } else {
          C.dup(1 + i + t);
          C.push((1 + i * t + j) * 32);
          C.mload();
          C.dup(3 + i + j);
          C.mulmod();
          C.dup(2 + i + t);
          C.swap(2);
          C.addmod();
        }
      }
    }
    for (let i = 0; i < t; i++) {
      C.swap(t - i + (t - i - 1));
      C.pop();
    }
    C.push(0);
    C.mload();
    C.jmp();
  }

  // Selector check: poseidon(uint256[n]) or poseidon(bytes32[n]).
  C.push("0x0100000000000000000000000000000000000000000000000000000000");
  C.push(0);
  C.calldataload();
  C.div();
  C.dup(0);
  C.push(keccak256(toUtf8Bytes(`poseidon(uint256[${nInputs}])`)).slice(0, 10));
  C.eq();
  C.swap(1);
  C.push(keccak256(toUtf8Bytes(`poseidon(bytes32[${nInputs}])`)).slice(0, 10));
  C.eq();
  C.or();
  C.jmpi("start");
  C.invalid();
  C.label("start");
  saveM();
  C.push(toHex256(field.q));
  for (let i = 0; i < nInputs; i++) {
    C.push(0x04 + 0x20 * (nInputs - i - 1));
    C.calldataload();
  }
  C.push(0);
  for (let i = 0; i < nRoundsF + nRoundsP; i++) {
    ark(i);
    if (i < nRoundsF / 2 || i >= nRoundsP + nRoundsF / 2) {
      for (let j = 0; j < t; j++) sigma(j);
    } else {
      sigma(0);
    }
    const strLabel = "aferMix" + i;
    C._pushLabel(strLabel);
    C.push(0);
    C.mstore();
    C.jmp("mix");
    C.label(strLabel);
  }
  C.push("0x00");
  C.mstore();
  C.push("0x20");
  C.push("0x00");
  C.return();
  mix();
  return C.createTxData();
}

const abi = (n) => [
  { constant: true, inputs: [{ internalType: `bytes32[${n}]`, name: "input", type: `bytes32[${n}]` }], name: "poseidon", outputs: [{ internalType: "bytes32", name: "", type: "bytes32" }], payable: false, stateMutability: "pure", type: "function" },
  { constant: true, inputs: [{ internalType: `uint256[${n}]`, name: "input", type: `uint256[${n}]` }], name: "poseidon", outputs: [{ internalType: "uint256", name: "", type: "uint256" }], payable: false, stateMutability: "pure", type: "function" },
];

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const field = loadField(arg("--field", "bls12-381"));
const out = arg("--out", path.join(ROOT, "lib/poseidon_bytecode.json"));
const result = {
  PoseidonT3: { bytecode: createCode(field, 2), abi: abi(2) },
  PoseidonT4: { bytecode: createCode(field, 3), abi: abi(3) },
};
fs.writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
console.log(`wrote ${out}`);
