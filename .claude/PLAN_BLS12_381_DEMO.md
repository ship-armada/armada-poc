# BLS12-381 Armada Demo: Execution Plan

> **Shortcuts register:** every demo-grade shortcut is tracked in `.claude/BLS12_381_DEMO_SHORTCUTS.md`. Update it alongside this plan.

> **Branches:** armada-circuits [`feature/bls12-381`](https://github.com/ship-armada/armada-circuits/tree/feature/bls12-381) · armada-sdk [`feature/bls12-381`](https://github.com/ship-armada/armada-sdk/tree/feature/bls12-381) · armada-poc [`feature/674-bls12-381-demo`](https://github.com/ship-armada/armada-poc/tree/feature/674-bls12-381-demo) (this branch). Demo branches, never merged to `main`.

*Draft 2026-12-08. Goal: Armada running end to end on Sepolia with real Groth16 proofs over BLS12-381, for a demo and for benchmarks against today's BN254 pool. The demo is scripted (no UI); cross-chain is a stretch goal.*

> **Status against #662 / PLAN D1:** D1 (coax1d, 2026-12-06) says BLS12-381 is "not pursued" unless the PQ benchmarks fail *and* the advisory clears the curve. This plan is the costed fallback. Get team sign-off (comment on #662) before spending on it.

---

## 0. Scope

**Done means:**
1. On Sepolia, a fresh wallet shields USDC, makes a private transfer (1×2), and unshields (2×1 or 2×2).
2. Every proof is a real Groth16/BLS12-381 proof, generated client-side by `@armada/sdk` and verified on-chain through the EIP-2537 precompiles.
3. Every one of the 19 circuit shapes proves and verifies on Anvil. The four benchmark shapes (1×2, 2×2, 2×3, 8×4) also verify on Sepolia.
4. Benchmark numbers are recorded in `BENCHMARKS.md` format next to the BN254 baseline, which is measured by the same harness.
5. No proof bypass anywhere in the deploy path. `PrivacyPoolProofBypass` stays test-only.

**Not in scope (demo-grade on purpose):**

| Out of scope | Why | Label |
|---|---|---|
| Public trusted-setup ceremony | A demo needs keys, not trust | Artifacts released as **UNSAFE dev setup**, same as `v0.1.0-dev` |
| Audit | Demo | Every forked circom template carries a `// TODO: audit` |
| SALT / MPC custody (threshold Jubjub) | External team; nothing to gain for the demo | Feasibility note only (stretch S5) |
| Stock Railgun engine (`SDK_BACKEND=stock`) | Its Poseidon wasm is BN254-only and upstream won't change | The BLS branch is armada-SDK only |
| Migrating BN254 notes, keeping addresses compatible | Separate instance | Every 0zk address changes (the MPK is a Poseidon output) |
| Mainnet | — | — |
| Interface UI | Decided 2026-12-08: a scripted demo is enough | Not planned |
| Cross-chain, relayer-v2 | Not needed to prove the curve works | Cross-chain is stretch S1; relayer-v2 not planned |

---

## 1. What the code survey found

**Contracts** (POC, `main` @ `a1eb1778`):
- All curve and field dependence is in `contracts/privacy-pool/`:
  - `types/PoolTypes.sol`: `SNARK_SCALAR_FIELD`; `G1Point`/`G2Point` as `uint256` coordinates.
  - `types/SnarkTypes.sol`: BN254 ecAdd/ecMul/ecPairing; on-chain negation of A using `mulmod` over BN254's base field.
  - `PrivacyPool.sol:509-543`: `verify`, which assembles the public inputs.
  - `modules/VerifierModule.sol`: VK registry in storage, keyed by (N, M); `hashBoundParams`.
  - `storage/PrivacyPoolStorage.sol:131`: hard-coded `ZERO_VALUE`.
  - `types/PoseidonLibs.sol`: link stubs. Real bytecode comes from `lib/poseidon_bytecode.json` (circomlibjs output).
  - `% SNARK_SCALAR_FIELD` and npk bound checks in `ShieldModule`, `TransactModule` and `PrivacyPoolClient.sol:342`.
- `PrivacyPoolClient` **never verifies proofs**, so EIP-2537 is needed on the hub only. Sepolia has had EIP-2537 since Pectra.
- Tooling constraints:
  - Foundry runs with `evm_version = "london"` and solc 0.8.17. The precompiles need a Prague execution spec, so this needs checking (M0).
  - Hardhat tests run against Anvil, which already runs a Prague-or-later spec.
  - Halmos almost certainly doesn't model the EIP-2537 precompiles.
- 11 Hardhat test files and `scripts/contract-vectors/lib/builders.ts` compute Poseidon through `circomlibjs`, which is BN254.
- Existing end-to-end harnesses to copy:
  - `scripts/capture/e2e-armada-circuits{,-sepolia}.ts` (stock engine)
  - `scripts/capture/e2e-{facade,tx,shield,sync}-differential.ts` (armada SDK)

**Existing BLS12-381 verifier work:** `codeberg.org/armada/evm-bls12-381-groth16-verifier` (Rust, arkworks) plus `evm-bls12-381-groth16-verifier-test` (Foundry).
- It turns a circom `vkey.json` into a gnark-style Solidity verifier that uses G1MSM (0x0c) and the pairing check (0x0f).
- It also produces calldata from a circom proof.
- Its git history includes "fix: use correct limb endianness for fq elems".
- It only verified a 1-input toy proof, and its test VK is BN128 leftover data.
- **Treat it with scepticism; it may not apply to our use case.** Its model differs from ours: one verifier contract per VK, constants baked in, versus our single verifier reading per-shape VKs from storage. It has only been exercised on a toy, and it's unaudited.
- Use it as **one independent comparison point**, never as an authority. Where it disagrees with our code, the EIP-2537 spec and snarkjs/arkworks verification decide. Don't copy its Solidity into the pool; our verifier is written against the EIP-2537 spec.
- Every later mention of "the codeberg generator/encoder" carries this caveat.

**Circuits** (armada-circuits; freshest code is `feature/ceremony-tooling` @ bf31c36 on top of `origin/main` c9daaab; the T7 checkout is on an older branch):
- `Transact(N, M)`: 19 one-line mains. 20,250 constraints (1×1) up to 94,155 (8×4). `ptauPower: 17`.
- Public inputs are `[merkleRoot, boundParamsHash, nullifiers[N], commitmentsOut[M]]`.
- Poseidon is used with 2, 3 and 5 inputs (5 inside EdDSA) and with 2+N+M inputs for the signed message. That means state widths **t ∈ {3…12, 15}**.
- circomlib 2.0.5 is an npm dependency, not vendored. Hard-coded BN254 constants live in:
  - `poseidon_constants.circom`
  - `Num2Bits_strict`/`Bits2Num_strict` (254 bits)
  - `aliascheck` (`CompConstant(-1)`)
  - `compconstant` (127 bit-pairs)
  - BabyJubJub a/d, BASE8 and the subgroup order in `babyjub`, `montgomery`, `escalarmul*` and `eddsaposeidon`
- Build: `circom … --O1` with **no `--prime` flag**, so it compiles for bn128.
- Phase 1: Hermez `powersOfTau28_hez_final_17.ptau`, which is BN254-only.
- `tool/src/snark.ts` (ceremony tool) is BN254-specific. The demo doesn't need the ceremony tool.
- Tests: `tests/diff-test.js` replays fixtures captured from the live SDK. The uniqueness and malleability tests use circomlibjs, and the malleability test hard-codes BabyJubJub's order.

**SDK** (armada-sdk @ `555621f4`, as pinned by the POC):
- 63 curve-dependent files. All Poseidon, BabyJubJub, EdDSA and field code is in `vendor/railgun-engine/src`, reached through one gateway, `src/core/index.ts`.
- One central Poseidon wrapper: `vendor/.../utils/poseidon.ts`, over `poseidon-hash-wasm` with a circomlibjs fallback.
- One `SNARK_PRIME` (`vendor/.../utils/constants.ts`). `MERKLE_ZERO_VALUE`, `hashBoundParams` and the NFT token hash derive from it.
- EdDSA: `keys-utils.ts` (`signPoseidon` / `verifyPoseidon`), `babyjubjub.ts` (pack/unpack), `bip32.ts` (the `"babyjubjub seed"` HMAC key).
- Native code calls circomlibjs directly in one place: `src/wallet/keys-validate.ts`.
- The prover is mostly curve-agnostic. Exceptions:
  - `curve_bn128` worker teardown (`snarkjs-prover.ts:71`)
  - `curve: 'bn128'` (`groth16-format.ts:33`)
  - The G2 coordinate swap and the `uint256`-based proof ABI in `src/tx/serialize.ts`, `decode.ts` and `wrappers.ts`, plus 10 vendor ABI files
- Fixtures to regenerate: `test/vectors/*.json` (10 files) and `test/fixtures/prover/mul.*`.
- The browser build inlines `poseidon-hash-wasm`.

---

## 2. Decisions

B1 and B2 decided 2026-12-08. The rest are recommendations to confirm as each milestone starts.

| # | Decision | Choice / recommendation | Why |
|---|---|---|---|
| **B1** | Where the code lives | **Decided:** **long-lived demo branches, changed in place**: `armada-circuits feature/bls12-381`, `armada-sdk feature/bls12-381`, `poc feature/<issue>-bls12-381-demo`. Don't merge to `main` unless D1 is revisited. | Smallest diff, and no risk to `main`'s BN254 surface. BN254-vs-BLS benchmarks compare `main` with the branch. Parallel directories would double the consensus-critical surface for a demo. |
| **B2** | Spend authorization in the circuit | **Decided:** **Jubjub EdDSA-Poseidon**, a faithful port | Like-for-like benchmark against BabyJubJub. Answers the "would we need Jubjub" question with constraint counts. Fallback if the forked templates slip: hash-only authorization (prove knowledge of the spend secret), as in the PQ plan. |
| **B3** | Poseidon parameters | circomlib-style Poseidon: x⁵ S-box (valid, since gcd(5, r−1) = 1 for BLS12-381's r), R_F = 8, R_P from the reference security script, Grain-LFSR constants, widths t = 3…12 and 15. **One generator script** writes the constants for circom, Solidity and TS. | One source of truth across three implementations. Use a plain (unoptimized) circom template first: in R1CS the linear layers cost no constraints, so the count matches, and it's simpler to review. |
| **B4** | Where VKs are stored | **Keep the storage registry** (`setVerificationKey`), with points in EIP-2537 layout | Faithful port. Each BLS point is twice as many storage slots, so cold SLOADs will make up a noticeable share of verify gas (rough estimate: about 88 slots for 8×4, versus about 56 today). Measure it. Variant S3 (per-shape verifier contracts with constants baked in, possibly built from the codeberg generator after vetting) is the optimized comparison. |
| **B5** | Negation in the pairing equation | **Store −β, −γ, −δ in the VK** and check e(A,B)·e(α,−β)·e(vkX,−γ)·e(C,−δ) = 1 | No 381-bit field arithmetic on-chain. This is the standard approach; gnark's Solidity verifier stores negated G2 constants the same way. |
| **B6** | Phase-1 powers of tau | **Local dev ptau**: `snarkjs powersoftau new bls12381 17` plus one contribution and a beacon, labelled UNSAFE | No Hermez-style public BLS12-381 ptau is ready in snarkjs format. A ceremony is out of scope. |
| **B7** | Sepolia footprint | **Hub only**: pool, modules, Poseidon, VKs, faucet, plus whatever the deploy order requires (§M6). Clients are stretch S1. | Clients only need the new field constant. Cross-chain adds nothing to the curve question. |
| **B8** | Solidity version | **Keep 0.8.17.** The precompiles are reached with `staticcall` to an address, so no new opcodes are needed. Add a Foundry profile `bls` with `evm_version = "prague"` for the tests that verify proofs. | `.claude/rules/solidity.md` pins 0.8.17. M0 checks that Foundry caps the compiler's EVM version for 0.8.17 while executing with Prague. |
| **B9** | Which circuit revision | Latest `origin/main`, which includes the input-distinctness fix | `v0.1.0-dev` predates the fix |
| **B10** | Who submits transactions in the demo | The demo wallet submits directly (no relayer) | Keeps the relayer out of the critical path. Relayer type-check and tests must still pass on the branch. |

---

## 3. Milestones

Estimates are in agent-days (AD), with a human in the loop for review and test runs. Every milestone ends with **evidence** someone else can re-run.

### M0: Toolchain spike (2–4 AD) — gate
Show that every tool handles BLS12-381 before committing.
1. Compile a toy circuit (Poseidon-free) with `circom 2.2.3 --prime bls12381`.
2. snarkjs 0.7.6:
   - `powersoftau new bls12381 17`: record time and memory.
   - Phase 2 on the toy circuit.
   - `groth16 prove`/`verify`.
   - Check the `curve` field and coordinate format in `vkey.json`.
3. Write a minimal toy verifier straight from the EIP-2537 spec (G1MSM + pairing check, negated G2 VK elements), with our own snarkjs-JSON → EIP-2537 encoder.
   - Foundry test under a `bls` profile (`evm_version = "prague"`, solc 0.8.17).
   - Confirm the limb endianness against a real snarkjs proof, and confirm that a tampered proof is rejected.
   - Optionally run the codeberg generator on the same vkey and proof as a comparison point (with the §1 caveat). If the two disagree, the spec decides.
4. Same toy verifier on **Anvil** and on **Sepolia**: record gas, plus G1MSM and pairing gas separately.
5. Check that the Halmos run doesn't break when the verifier is excluded. List which Halmos targets touch the verifier.

**Exit:** the toy proof verifies on Anvil and Sepolia (tx hash recorded). If anything fails here, stop and re-plan.

**M0 results (2026-12-08): gate passed.**
- Toolchain: circom 2.2.3 `--prime bls12381` and snarkjs 0.7.6 (`powersoftau new bls12381`, Groth16 setup/prove/verify) all work. `vkey.json` reports `curve: "bls12381"`; G2 coordinates come as `[c0, c1]`, which matches EIP-2537 order, so no swap is needed.
- On-chain: a spike verifier written from the EIP-2537 spec (G1MSM + G1ADD + PAIRING_CHECK, negated G2 VK elements, own snarkjs → EIP-2537 encoder) verifies a real toy proof (4 public inputs, full-width scalars):
  - **Foundry with solc 0.8.17 and `evm_version = "prague"`:** passes. The compiler accepts the setting and the precompiles run.
  - **Anvil 1.5.1:** runs Prague by default; the valid proof returns true and the tampered one false.
  - **Sepolia:** spike verifier deployed at [`0xAb36439332F46D5c3d810Df0542ca95eE4B7186f`](https://sepolia.etherscan.io/address/0xAb36439332F46D5c3d810Df0542ca95eE4B7186f). `eth_call` returns true for the valid proof and false for the tampered one. A state-changing `verifyAndRecord` transaction with the valid proof succeeded in block 12,298,280 (276,613 gas used, `ProofVerified` emitted). The same call with a tampered input reverts with `ToyVerifier: invalid proof` at estimation. Transaction hashes are on the address page.
  - Negative tests pass: tampered input, swapped A/C, input aliased by +r (reverts on the range check), off-curve point, non-zero padding byte.
- Gas for the toy shape (k = 4 inputs):
  - G1MSM 40.1k, G1ADD 1.4k, pairing 172.0k.
  - Whole verify about 245k inside Foundry; `eth_estimateGas` on Anvil 283k including the 21k base and 2,340 bytes of calldata.
  - The VK came from calldata here, not from storage, so B4's SLOAD cost isn't included.
- **Gas compared with today's BN254 verifier** (measured with the repo's real 1×2 proof fixture, `test-foundry/SnarkVerifier.t.sol` gas report):

  | Verifier, real proof | BN254 (today) | BLS12-381 (spike) |
  |---|---|---|
  | VK passed in memory (like-for-like) | 254.0k (1×2, 5 inputs) | 245.0k (toy, 4 inputs); ≈255k scaled to 5 inputs |
  | Pool path, VK from storage (`PrivacyPool.verify`) | 312.7k (1×2) | ≈370k (estimate: +≈26 cold SLOADs for 1×2, +≈42 for 8×4) |

  - Like for like, the curves cost about the same. BLS12-381's pairing check is cheaper (168k vs 181k for 4 pairs), but each public input costs more (≈8–10k through G1MSM vs ≈6k for BN254 ecMul + ecAdd). Large shapes therefore tilt slightly toward BN254 (8×4 est. +5–10%).
  - The real penalty is VK storage: every point takes twice the slots. S3 (VK constants in bytecode) or SSTORE2-style storage would remove most of it.
  - The proof adds 256 bytes of calldata (≈+4k gas).
  - **Verification is only ≈25–30% of a transfer.** The golden vectors give 760k gas for a 1×2 transfer without verification (1.11M for 8×4). That puts a BN254 1×2 transfer at ≈1.07M gas and a BLS 1×2 at ≈1.13M (est., +≈5%, almost all from VK storage reads). On-chain Poseidon is assumed to cost the same as on BN254; M3 measures it.
  - In USD, at the live mainnet reading on 2026-12-08 (base fee 0.125 gwei, Chainlink ETH/USD $1,432.72):

    | Gas price | 245k (verify only) | ≈1.07M (BN254 1×2 transfer) | ≈1.13M (BLS 1×2 transfer, est.) |
    |---|---|---|---|
    | 0.13 gwei (2026-12-08) | $0.05 | $0.20 | $0.21 |
    | 1 gwei | $0.35 | $1.53 | $1.62 |
    | 5 gwei | $1.75 | $7.66 | $8.10 |
    | 20 gwei | $7.02 | $30.66 | $32.38 |

    Relayer, shield and CCTP fees come on top and aren't gas.
- **Finding for M3** *(superseded 2026-12-09, register P2: the verifier forwards the remaining gas, because hard-coded prices could brick the immutable pool)*: a failing EIP-2537 call (bad encoding, off-curve point) consumes *all* gas forwarded to it (1.04B in the Foundry test). The pool's verifier should forward a bounded, input-size-derived gas amount to each precompile, not `gas()`.
- Proving-speed proxy: 60k-constraint multiplication chain (no Poseidon/EdDSA), snarkjs 0.7.6, Node 22.14, 3 runs, Apple M3 (8 cores, 8 GB):

  | | BN254 | BLS12-381 | Ratio |
  |---|---|---|---|
  | Prove time | 3.5–3.6 s | 6.6–6.8 s | ≈1.9× |
  | Peak RSS while proving | 752 MB | 806 MB | ≈1.07× |
  | zkey | 28.7 MB | 40.4 MB | 1.4× |
  | 2^16 ptau new + contribute + prepare phase2 | 10.5 min | 21 min | 2× |
  | Groth16 setup | 19 s | 40 s | 2× |

- **2^17 BLS12-381 ptau** (what M2 needs): new 3 s, contribute 2 min, **prepare phase2 41.7 min** (peak RSS 0.45 GB); final file 226 MB. A dev ptau already exists from this run (UNSAFE, spike entropy). Regenerate it with a documented beacon for the M2 release.
- Spike code (toy circuit, encoder, verifier, Foundry tests, benchmark scripts) is in the workspace `.context/bls-m0/`, not committed. The codeberg generator has not been run (optional comparison; not needed to pass the gate).

### M1: Primitive spec, reference implementation and vectors (5–8 AD)
New doc `BLS_PRIMITIVES.md` (in armada-circuits, the curve-level authority) that pins:
- **Field:** r = `52435875175126190479447740508185965837690552500527637822603658699938581184513` (BLS12-381 scalar field order).
- **Poseidon:** parameters for each width t (R_F, R_P, round constants, MDS matrix), the generator script and its seed. Same sponge convention as circomlib: capacity element 0, output is `state[0]`.
- **Jubjub:** twisted Edwards, a = −1, d = −10240/10241. Generator and Base8 (= 8·G, with the derivation stated), subgroup order ℓ (about 2^251.9), cofactor 8, point packing format. Check every value against `@noble/curves` jubjub.
- **EdDSA-Poseidon over Jubjub:** circomlibjs semantics (`r` from blake512 of the private key and the message, `S < ℓ`, verification with the 8·hm·A form). Message = `Poseidon(2+N+M)` over the public inputs, as today.
- **Key derivation:** BIP32-style master key with a new HMAC domain string, e.g. `"jubjub seed"`, so BLS keys can never collide with BabyJubJub keys. Same derivation paths.
- **Derived values:**
  - `ZERO_VALUE = keccak256("Railgun") % r`
  - `hashBoundParams = keccak256(abi.encode(bp)) % r`
  - The ERC20 token hash (zero-padded address) is unchanged; the NFT hash is reduced mod r.
- **Proof wire format:** EIP-2537 encoding.
  - Fp is 64 bytes big-endian (16 zero bytes, then 48 bytes), held as `(hi, lo)` `uint256` pairs.
  - **Fp2 is c0‖c1, with no BN254-style swap.**
  - Proof calldata is 512 B: A 128 + B 256 + C 128.

Deliverables:
- TS reference implementation (`@noble/curves` for Jubjub, our own Poseidon).
- `bls-vectors.json`: Poseidon for each width; npk, commitment, nullifier, MPK; Merkle roots (empty and populated); EdDSA signatures, including bad ones; a full `Transact` witness for 1×2 and 2×2.

**Exit:** a second, independent implementation agrees byte for byte on every vector. Use Python/Sage from the Poseidon reference repo, or Rust/arkworks (the codeberg workspace already depends on `ark-bls12-381`).

**M1 results (2026-12-08): done.** armada-circuits `feature/bls12-381` @ `73a9ec9`.
- Spec `docs/BLS_PRIMITIVES.md`; JS reference `bls/js`; Poseidon parameters for t = 2..17 in `bls/params/poseidon-bls12-381.json`; vectors in `bls/vectors/bls-vectors.json`, including full Transact witnesses for 1×2, 2×2, 2×3 and 8×4. Run with `npm run test:bls`.
- **Second implementation:** plain Python (`bls/py`), no shared code. It regenerates the Poseidon constants with its own Grain port and recomputes every vector (251 checks). It checks every relation Transact constrains, and rejects tampered vectors.
- **External anchors:**
  - The generator reproduces circomlib's BN254 constants and MDS for all 16 widths, and circomlibjs hash outputs.
  - It reproduces the hadeshash reference BLS12-381 files for t = 3 and t = 5 exactly.
  - The generic EdDSA reproduces circomlibjs signatures on BabyJubJub.
  - A captured BN254 on-chain transfer replays exactly through the same primitives with BN254 parameters.
- **Choices made in M1** (spec §10):
  - BLAKE2b-512 replaces BLAKE-512 in EdDSA key expansion and nonces (off-circuit only).
  - BIP32 HMAC domain is `"jubjub seed"`.
  - Base8 = 8 × the `@noble/curves` Jubjub base point.
  - The nullifying-key preimage is reduced mod r explicitly.
  - Point packing keeps circomlib's format.
- **Open:** the hadeshash MDS subspace-trail checks (`algorithm_1..3`, Sage) are not ported. The matrices are reference-confirmed only for t = 3 and 5; the other 14 widths take the first Grain candidate. TODO before any production use.

### M2: Circuits on armada-circuits `feature/bls12-381` (8–12 AD)
1. Fork the circomlib templates we use into `src/lib/bls/`, each with an ABOUTME header and an audit TODO:
   - `poseidon` and its generated constants file
   - `Num2Bits_strict`/`Bits2Num_strict` (255 bits)
   - `AliasCheck`
   - `CompConstant`: rework for a 255-bit field (the bit-pair layout and the `Num2Bits(135)` sum change). **Highest-risk item; review it line by line.**
   - Jubjub `Add`/`Dbl`/`IsOnCurve`
   - Montgomery conversion (Jubjub's Montgomery A and B)
   - `EscalarMulAny`/`EscalarMulFix` (adjust the window and segment sizes to the new bit lengths)
   - `EdDSAPoseidonVerifier` (Jubjub ℓ−1 constant, scalar width)
2. `Transact.circom`: logic unchanged; only the includes change. Re-check the overflow comment on `Num2Bits(120)` for the new p (p ≈ 2^254.9, so the bound still holds).
3. Build:
   - `scripts/compile.sh` gets `--prime bls12381`.
   - `setup-dev.sh` gets the B6 ptau and phase 2 for all 19 shapes.
   - Package a `v0.1.0-bls-dev` release: tarball plus `SHA256SUMS`, same layout as `v0.1.0-dev`, marked UNSAFE.
4. Tests:
   - Port `diff-test.js` to fixtures generated from the M1 vectors. No SDK capture exists yet; that comes in M4.
   - Port `nullifier-uniqueness-test.js` and `eddsa-malleability-test.js` to Jubjub ℓ.
   - Add negative tests for each forked template: S ≥ ℓ, off-curve A and R8, small-order points, non-canonical field-element aliases, and a 255-bit `CompConstant` edge case.
   - `npm run lint:circom` (circomspect) must be clean or have each finding accepted with a reason.
5. Record constraint counts for all 19 shapes next to the BN254 table.

**Exit:** all 19 shapes compile; dev zkeys exist; the test suite is green; the release is published.

**M2 results (2026-12-08): done.** armada-circuits `feature/bls12-381` @ `a4dfaf1`; release `v0.1.0-bls-dev` (UNSAFE pre-release; tarball sha256 `ca179259…cc08`, SHA256SUMS sha256 `0aac7c79…493b`).
- `src/lib/bls/` holds Poseidon, bitify, comparators, Jubjub and EdDSA. `Transact` and `MerkleTreeProof` change only their includes. The build is `circom --prime bls12381`.
- **Design (simple over clever):**
  - Poseidon keeps its state as linear combinations, with signals only at S-boxes.
  - The constant comparison is a plain MSB-first scan, replacing circomlib's 254-bit `CompConstant`.
  - Jubjub uses the complete addition law with double-and-add (no Montgomery windows).
  - The EdDSA verifier also constrains R8 and A on-curve.
- **Tests: `npm test` passes 51 JS + 6 Python:**
  - each template against the reference;
  - the four vector witnesses on the compiled circuits;
  - every tampered witness re-signed so it fails only at the targeted constraint (balance, double spend, nullifier, membership, commitment, wrapped 2^120 value, S + ℓ, wrong signer), with the failing line asserted;
  - real Groth16 prove/verify for 1×2, 2×2, 2×3 and 8×4.
- **Constraints:** 12,731 (1×1) up to 47,952 (8×4), against 20,250 to 94,155 for BN254 on `main`.
  - **The ≈2× gap is not the curve.** circomlib's Poseidon keeps 274 linear constraints per `Poseidon(2)` under `--O1` (243 + 274; 240 under `--O2`), against 240 + 3 here.
  - EdDSA: 6,958 here vs 8,086 for circomlib's BN254 verifier.
  - **M7 must compare against BN254 compiled with `--O2` or with the same Poseidon template.**
- **First proving read** (snarkjs, Node, M3 8 GB): 1×2 ≈1.8 s, 2×2 ≈2.5 s, 2×3 ≈2.5 s, 8×4 ≈6.1 s; peak memory 0.5–0.7 GB. zkeys are 15–81 MB; the release tarball is 453 MB (297.6 MB for BN254 `v0.1.0-dev`).
- **Dev setup** reuses the M0 2^17 ptau (single random contribution, sha256 `e4d648b5…06ed`, passes `snarkjs powersoftau verify`).
- The BN254 tests (`diff-test`, nullifier-uniqueness, eddsa-malleability) are dropped from `test.sh` on this branch. They replay BN254 fixtures; their checks are covered by the BLS tests above.

### M3: Contracts on the POC branch (6–9 AD)
Can start once M1 has frozen the vectors; it doesn't need M2's release until the real-proof tests.
1. **`types/PoolTypes.sol`:**
   - `SNARK_SCALAR_FIELD` becomes BLS r.
   - `G1Point {xHi, xLo, yHi, yLo}` and `G2Point {x: c0 hi/lo, c1 hi/lo; y: …}`, so that `abi.encode` produces precompile input directly.
   - Update the comments.
2. **`types/SnarkTypes.sol`, rewritten as `Snark` for BLS12-381:**
   - Require every input to be `< r` (G1MSM does not reduce scalars, so this check is what prevents aliasing).
   - Compute vkX with **one G1MSM call** (0x0c) over `ic[1..]`, then one G1ADD (0x0b) for `ic[0]`.
   - **One pairing check** (0x0f) with the B5 negated G2 elements.
   - Check both `staticcall` success and the 32-byte return value.
   - Forward a bounded gas amount to each precompile, derived from the input count (M0 finding: a failed EIP-2537 call burns all forwarded gas).
   - The precompiles perform the subgroup checks for G1MSM and pairing, so no point validation is needed on-chain. Document that.
3. **`PrivacyPool.verify`:** "VK set" test becomes `alpha1.xHi | alpha1.xLo != 0`. The public-input assembly is unchanged apart from the modulus.
4. **`PrivacyPoolStorage.ZERO_VALUE`:** take the new constant from M1.
5. **Poseidon on-chain:**
   - A generator script (adapted from circomlibjs `poseidon_gencontract`, or a Yul template) writes `lib/poseidon_bls_bytecode.json` for T3 and T4. `mulmod` still works because r < 2^255.
   - Point the Foundry `PoseidonLinker` and the Hardhat loaders at the new file.
6. **`lib/artifacts.ts` `formatVKeyForSolidity`:** BLS encoding, negated G2 elements, BN254 G2 swap removed. Cross-check against snarkjs `groth16.verify` on the same VK (the codeberg encoder is optional extra comparison only).
7. **Tests:**
   - Foundry `bls` profile:
     - Real-proof fixtures for all 19 shapes.
     - Negatives: tampered A/B/C, point not in the subgroup, input ≥ r, wrong IC length, unregistered shape.
     - Poseidon and Merkle known-answer tests against `bls-vectors.json`.
     - A differential test against off-chain verification (snarkjs, and arkworks if M1 builds it) for the same VK and proofs. The codeberg verifier is an optional extra comparison.
   - The 11 Hardhat files and `contract-vectors/lib/builders.ts`: swap the circomlibjs Poseidon for a shared helper wrapping the M1 reference implementation.
   - Halmos: exclude the verifier and keep everything else.
8. **Gas:** per-shape `verify` gas on Anvil, split into SLOAD, MSM and pairing.

**Exit:** `npm run test:forge` (including the `bls` profile), `test:all` and `halmos` are green on the branch.
**M3 results (2026-12-08): done.** Branch `feature/674-bls12-381-demo` @ `6559142f` (pushed).
- **Contracts:**
  - `PoolTypes`: `SNARK_SCALAR_FIELD` is BLS12-381's r. `G1Point {uint256[2] x; uint256[2] y}` and `G2Point {uint256[4] x; uint256[4] y}` use EIP-2537 [hi, lo] words with c0 first. `VerifyingKey` stores `beta2Neg` / `gamma2Neg` / `delta2Neg`.
  - `SnarkTypes`: rewritten as one G1MSM, one G1ADD and one PAIRING_CHECK, each forwarding the remaining gas (originally exact EIP-2537 prices; changed 2026-12-09, register P2). Inputs must be `< r`.
  - Router "key set" check uses both words. `ZERO_VALUE` = keccak("Railgun") mod r, written in decimal.
  - Poseidon bytecode comes from `scripts/gen-poseidon-bytecode.mjs`, a circomlibjs port that **reproduces main's BN254 libraries byte for byte**. `lib/poseidon_bytecode.json` is replaced in place.
- **Foundry:** `evm_version = "prague"` (the precompiles need it; each solc version caps its own codegen target). The B8 `bls` profile wasn't needed. A single profile covers everything.
- **Tests:**
  - **Foundry 968 + 4 new, all passing.**
    - `SnarkVerifier.t.sol` uses a real BLS12-381 1×2 proof fixture, built offline by `scripts/capture/capture-bls-snark-fixture.ts` with a real `BoundParams` hash. It covers the library and the full router with the stored key.
    - New verifier tests: padding byte, input aliased by +r, c0/c1 swap, and verification independent of the gas budget (`test_verificationIndependentOfGasBudget`, replacing the earlier cheap-failure test; register P2).
    - `BlsPoseidon.t.sol` checks the on-chain T3/T4, `ZERO_VALUE` and the empty root against the circuits' vectors.
  - **Hardhat 1,109 + 8 new (`test/bls_primitives.ts`), all passing.** Tests use a BLS `buildPoseidon` drop-in (`lib/bls/poseidon.ts`) in place of circomlibjs.
- **Gas** (1×2, real proof):

  | Path | BLS12-381 | BN254 |
  |---|---|---|
  | `PrivacyPool.verify`, key read from storage | 406,120 | 312,697 |
  | Library, key in memory | 303,658 | 254,003 |
  | `setVerificationKey` (1×2) | 1.31M gas | — |

  The doubled point sizes cost more in storage reads and memory copies than my ≈370k estimate. M7 breaks this down, and S3 (key in bytecode) addresses it.
- **`scripts/fetch-circuits.sh`** is pinned to `v0.1.0-bls-dev` and checked end to end: 19 shapes installed with every file checksum-verified.
- **Docs:** `specs/PRIVACY_POOL_CONTRACT.md` has a branch banner, and its curve-dependent rows (§2, §2.1, §3, §5.6, §9.2, `Snark` row) are updated. README crypto table updated.
- **Halmos** (`halmos --match-contract '^Halmos'`, the three `Halmos*` suites): 15 pass, 6 time out at the 60 s solver limit, 0 counterexamples. The timeouts are in crowdfund allocation and fee math, untouched here, and **the same 6 time out with `evm_version = "london"`**, so they predate this branch.
  - Bare `npm run halmos` also runs every invariant suite symbolically and did not finish in 15 minutes. That's how the script is defined on `main` too.
- The secrets hook flags public constants. `lib/poseidon_bytecode.json`, `lib/bls/eip2537.ts` and `scripts/gen-poseidon-bytecode.mjs` were added to its `ALLOWED_FILES`, with reasons, following the existing pattern (`main`'s bytecode file predates the hook).
- **Not applicable on this branch** (BN254-only tools, left unchanged):
  - the contract golden-vector corpus (`test-foundry/fixtures/contract-vectors*`, replayed manually);
  - the stock-engine capture scripts (`capture-snark-fixture.ts`, `capture-reference-vectors.ts`, `capture-sdk-primitives.ts`, `capture-multi-shape.ts`).

### M4: SDK on armada-sdk `feature/bls12-381` (10–15 AD)
Can start once M1 has frozen the vectors; the end-to-end prove step needs M2.
1. **Vendor primitives, swapped in place:**
   - `utils/poseidon.ts` uses BLS Poseidon (pure TS first; wasm only if M7 shows it's the bottleneck).
   - `utils/constants.ts` `SNARK_PRIME` (the zero value and bound-params hash follow automatically).
   - `keys-utils.ts` EdDSA moves to Jubjub.
   - `key-derivation/babyjubjub.ts` (pack/unpack) and `bip32.ts` (domain string).
   - Rebuild `vendor/.../dist`.
2. **Native code:**
   - `wallet/keys-validate.ts`: Jubjub on-curve and subgroup checks, with the identity point.
   - `wallet/external-signer.ts`, `wallet/shareable-viewing-key.ts` (packing), `circomlibjs.d.ts`.
   - Drop the `circomlibjs` and `poseidon-hash-wasm` dependencies and the wasm inlining in `tsup.config.ts`. Update `browser-safety.test.ts` to match.
3. **Prover:**
   - Tear down the `curve_bls12381` worker.
   - `groth16-format.ts` curve string.
   - Recompile `test/fixtures/prover/mul.*` with `--prime bls12381`.
4. **Proof ABI:**
   - `tx/serialize.ts` `proofTuple`: EIP-2537 hi/lo split, **G2 swap removed**.
   - `tx/decode.ts` `TRANSACTION_STRUCT` and `tx/wrappers.ts` ABI strings.
   - The 5 vendor ABI JSON files and the 5 typechain files.
5. **Tests:**
   - Regenerate `test/vectors/*.json` from the M1 reference implementation. There's no engine to capture from, so the differential test becomes SDK ↔ reference ↔ circuit witness.
   - Fix the roughly 10 test files that hold curve-specific expectations.
6. Update `SPEC.md` (pinned-core table) and `README.md` on the branch.

**Exit:** the SDK suite is green, and the SDK proves 1×2 with the M2 zkey and passes `groth16.verify`.

**M4 results (2026-12-08): done.** armada-sdk `feature/bls12-381` @ `e07a5129` (pushed), branched from the POC's pinned SDK commit `555621f4`.
- **Vendored engine:** BLS12-381 primitives in `vendor/railgun-engine/src/utils/bls/` (TypeScript port of the M1 reference). The existing wrappers point at them:
  - `poseidon.ts` (reduces mod r like the BN254 implementations did);
  - `keys-utils.ts` EdDSA (Jubjub + BLAKE2b-512);
  - `Babyjubjub` pack/unpack (name kept, Jubjub inside);
  - `bip32.ts` domain `"jubjub seed"`;
  - `SNARK_PRIME`.
  - `@railgun-community/circomlibjs` and `poseidon-hash-wasm` were removed. `browserify-aes` became a direct dependency, because it used to arrive through circomlibjs and the vendored AES needs it.
- **SDK code:**
  - Key validation uses Jubjub on-curve and subgroup checks.
  - Proof calldata is in EIP-2537 layout (`serialize.ts`, `TRANSACTION_STRUCT`).
  - The prover tears down the `curve_bls12381` worker pool.
  - **Cross-repo anchor:** the SDK's `transact` / `atomicCrossChainUnshield` / `lendAndShield` / `redeemAndShield` selectors equal the POC demo contracts' (`0x653233d0`, `0xfd0fcb1e`, `0xfc763c36`, `0x6620737f`).
- **Vectors:** `test/vectors/` was regenerated by `scripts/regen-bls-vectors.mjs`. It keeps the captured inputs and recomputes outputs with the **independent armada-circuits reference**, so parity is against the reference, not against the SDK itself. The BN254-only sections (on-chain cross-check, testnet address, captured proof) were dropped.
- **Prover fixture:** `test/fixtures/prover/mul.*` was rebuilt for BLS12-381 (`scripts/build-prover-fixture.sh`, source in `mul.circom`).
- **Tests:** 293 pass, including 8 new ones covering Jubjub key validation (small-order rejection), the parameter pin, reduction, packing and EdDSA tampering. Typecheck and lint are clean. The browser ESM build passes browser-safety and is about 8 MB, down from about 13 MB without the Poseidon wasm.
- **End-to-end evidence (one-off script):** the SDK's prover proves the real 1×2 BLS12-381 circuit (`v0.1.0-bls-dev`) on the M1 witness in 1.8 s, verifies it, and `buildTransactCalldata` encodes it (selector `0x653233d0`, 1,316 bytes).

### M5: POC integration and local end-to-end run (5–8 AD)
1. Pin the BLS SDK commit. Point `scripts/fetch-circuits.sh` at `v0.1.0-bls-dev` (tag plus both SHA-256s).
2. Set `SDK_BACKEND` to `armada` on the branch. Make the stock engine paths in `lib/sdk/*` fail loudly with "BN254-only", never silently.
3. `scripts/deploy_privacy_pool.ts` loads the BLS Poseidon bytecode and BLS vkeys; `npm run setup` runs on the three Anvil chains.
4. New script `scripts/capture/e2e-bls.ts` (ABOUTME header), built from `e2e-facade-differential.ts` with the stock side removed:
   - shield, then 1×2 transfer, then 2×2 transfer, then unshield
   - then a loop that proves and submits one transaction for each of the 19 shapes
   - asserts on balances and Merkle roots
5. `relayer/` must type-check (`tsc --project tsconfig.ci.json`) and pass `broadcaster-fee-verifier` tests against the BLS SDK, even though the demo doesn't route through it.
6. Run `test:sdk-backend`.

**Exit:** the local end-to-end run is green with real proofs, and the deployed pool bytecode matches `PrivacyPool`, not `PrivacyPoolProofBypass` (assert this in the script).

**M5 results (2026-12-09): done.** POC `feature/674-bls12-381-demo` @ `8a71982d` (pushed).
- **SDK pin:** `@armada/sdk` pinned to armada-sdk `e07a5129`. The installed build was checked to hash over BLS12-381.
- **Stock engine disabled:** `lib/sdk/init.ts` `initializeEngine` now throws `STOCK_ENGINE_DISABLED_MESSAGE` (BN254-only). There's no env override; the original body stays type-checked behind a `boolean` constant. `SDK_BACKEND` defaults to `armada`.
- **Relayer:** `relayer/lib/transact-shape.ts` gets the EIP-2537 proof tuple and the new selectors (`0x653233d0` / `0xfc763c36` / `0x6620737f` / `0xfd0fcb1e`), checked to equal the compiled contracts and the SDK.
  - The relayer's stock-wallet test now pins the same invariants (deterministic derivation, 0zk address shape) through `@armada/sdk`, and asserts the stock engine refuses to start.
  - Relayer tests: 202 pass. The relayer itself isn't used by the demo; it still boots its BN254 stock wallet, so it would refuse to start on this branch.
- **SDK seam test:** `test/sdk-backend` checks against `scripts/capture/vectors/keyset-vectors-bls12381.json`, the reference-generated vectors copied from armada-sdk. It passes (4).
- **Local deploy:** `npm run setup` on three Anvil chains passes: 19 BLS12-381 verifying keys loaded, verification 76 passed / 0 failed.
- **`scripts/capture/e2e-bls.ts`** (armada SDK only) **passes**:
  - The deployed pool rejects an all-zero proof, so real verification is on.
  - Shield 10 USDC, giving 9.95 after the 50 bps fee.
  - 1×2 transfer, then a 2×2 transfer spending two notes.
  - Unshield: 2 USDC arrives at the EVM address, and shielded balances reconcile.
  - **One real proof per shape, all 19 verified on-chain**, each through a fresh wallet holding exactly N notes and paying M recipients.
- **Per-shape numbers** (snarkjs proving in Node, Apple M3; transact gas on Anvil):

  | Shape | Prove (ms) | Gas | Calldata (B) |
  |---|---|---|---|
  | 1×1 | 1,792 | 1,114,371 | 1,700 |
  | 1×2 | 1,887 | 1,143,436 | 2,148 |
  | 1×3 | 1,947 | 1,208,553 | 2,596 |
  | 2×1 | 2,728 | 1,152,128 | 1,732 |
  | 2×2 | 2,724 | 1,217,181 | 2,180 |
  | 2×3 | 2,981 | 1,252,146 | 2,628 |
  | 3×1 | 3,475 | 1,179,625 | 1,764 |
  | 3×2 | 3,368 | 1,296,246 | 2,212 |
  | 3×3 | 3,451 | 1,298,121 | 2,660 |
  | 4×1 | 3,965 | 1,223,254 | 1,796 |
  | 4×2 | 4,009 | 1,268,891 | 2,244 |
  | 4×3 | 3,935 | 1,366,120 | 2,692 |
  | 5×1 | 4,244 | 1,283,064 | 1,828 |
  | 5×2 | 4,179 | 1,317,745 | 2,276 |
  | 6×1 | 5,506 | 1,326,408 | 1,860 |
  | 6×2 | 5,626 | 1,451,154 | 2,308 |
  | 7×1 | 5,879 | 1,369,838 | 1,892 |
  | 8×1 | 6,640 | 1,402,299 | 1,924 |
  | 8×4 | 6,364 | 1,573,351 | 3,268 |

  The 1×2 transfer at ≈1.14M gas matches the M0 estimate (≈1.13M). Proving time includes witness generation.
- Hardhat 1,117 and Foundry 972 (unchanged since M3) pass. Anvil was shut down after the run.

### M6: Sepolia deploy and end-to-end run (3–5 AD)
1. Deploy as a separate instance, e.g. `bls1` (manifest in armada-deployments, or `*-sepolia-bls-v3.json`). Never overwrite the BN254 Sepolia manifests. Run from a scratch checkout under `.context/`, not a working checkout someone is operating from.
2. Follow the documented deploy order. Governance has to come before the pool (treasury) and yield (adapter registry). For the demo, deploy the minimal governance the scripts require. Yield and the fee module are optional; leave them out unless the demo needs them.
3. `scripts/capture/e2e-bls-sepolia.ts`: shield, 1×2, 2×2, unshield, plus 2×3 and 8×4. Record tx hashes. Verify the contracts on Etherscan.
4. Label the demo "UNSAFE dev setup, BLS12-381 demo" wherever it's shown.

**Exit:** the steps above have succeeded on Sepolia, with Etherscan links recorded.

**M6 results (2026-12-09): done.** POC `8f01b917` (pushed). Instance `bls1`: Ethereum Sepolia hub plus an OP Sepolia client.
- **Deployed with `ARMADA_DEPLOYMENTS_DIR=deployments/instances/bls1`, `CLIENT_COUNT=1`.** This is a new override honoured by `scripts/deploy-utils.ts`, `deploy_faucet.ts` and the relayer (`relayer/lib/deployments-dir.ts`). The committed Sepolia manifests are untouched; the manifests live in the gitignored instance dir. Published (2026-12-09) to armada-deployments on branch `bls12-381-demo` only ([`testnet/bls1`](https://github.com/ship-armada/armada-deployments/tree/bls12-381-demo/testnet/bls1)), with a README for running your own tests; fetch with `npm run fetch-deployment -- bls1 --ref bls12-381-demo` (round trip checked byte-identical).
- **Deploy order:** CCTP config (hub + client), governance, privacy pool with all 19 BLS12-381 verifying keys, client pool, mock Aave, yield, linking (timelock-gated adapter authorization), fee module. Crowdfund, gasless wrappers and faucets were skipped. One public-RPC socket drop during the Poseidon library deploy; resumed from that step.
- **Addresses:**
  - PrivacyPool (hub) [`0x556A44ABf7e85Ea0AA5113d417Aeb7E751E4f907`](https://sepolia.etherscan.io/address/0x556A44ABf7e85Ea0AA5113d417Aeb7E751E4f907), deploy block 12,303,146
  - PrivacyPoolClient (OP Sepolia) [`0x8dDd5A564EeC43507c0808A8BAe798240AE3a453`](https://sepolia-optimism.etherscan.io/address/0x8dDd5A564EeC43507c0808A8BAe798240AE3a453)
  - Yield vault `0xAA2C4D8f00Dc3fd735e7ff3677B710F95fD4832B`, adapter `0x7A7CC25Ca29638B00759cdc570DF6b8BFF62D933`
- **`e2e-bls.ts` on Sepolia passes** (deployer plays every EVM role; amounts scaled down; shapes 2×3 and 8×4):
  - shield 2 USDC (1.99 after fee), then 1×2 transfer (1,538,465 gas), 2×2 transfer (1,554,953), unshield (1,506,216; USDC arrived);
  - `lendAndShield` (2,422,310), `redeemAndShield` with a fee note (2,553,378);
  - 2×3 (1,634,917), 8×4 (2,590,201).
  - Gas on Sepolia is consistently **higher than on Anvil** for the same operations (8×4: 2.59M vs 1.63M). Investigate in M7.
- **`e2e-bls-xchain.ts` on Sepolia passes** with the relayer in real CCTP mode (Iris sandbox) on a throwaway funded relayer key:
  - OP Sepolia → Sepolia `crossChainShield` 5 USDC: delivered and visible to the hub wallet after 16 s (4.974 USDC after the shield and CCTP fast fees);
  - Sepolia → OP Sepolia `atomicCrossChainUnshield` 2 USDC with a real proof binding the destination: 1×2, 1,606,410 gas, 3.1 s to prove; 1.9998 USDC arrived on OP Sepolia after 76 s.
- **Public-RPC hardening needed for the scripts** (register S9 / I7):
  - explicit nonces (`createNonceManager`);
  - balance reads pinned to the receipt block;
  - wallet syncs that re-poll until the expected state appears and retry `ROOT_MISMATCH` and "beyond current head" log errors.

### M7: Benchmarks (4–6 AD; the harness can start during M3)
**Scope decided 2026-12-09:**
- In: desktop native and desktop browser proving; the like-for-like BN254 baseline (as-shipped and `--O2`); on-chain gas attribution, including the Sepolia vs Anvil gap (register B4) and verifying-key storage cost (P3); wallet sync speed (S1).
- Out: phone, second-machine re-run.
- Results go in this plan plus a summary comment on #674 (not the `pq-armada` `BENCHMARKS.md`).

Use the PQ `BENCHMARKS.md` method so the numbers line up with both the BN254 and the PQ results:
- **Shapes:** 1×2, 2×2, 2×3, 8×4. Median of 5 runs, with min and max. Hardware and versions recorded. A second machine within ±20%.
- **Proving:**
  - Time and peak memory on desktop native (node snarkjs) and desktop browser (SDK worker). Phone is a stretch.
  - Download size (wasm + zkey).
  - Note: rapidsnark is, as far as we know, BN254-only, so BLS has no native fast prover. Report "snarkjs vs snarkjs" for both curves and flag the gap.
- **On-chain:**
  - Proof size (512 B vs 256 B).
  - Calldata per transfer.
  - `verify` gas: total, plus SLOAD / MSM / pairing.
  - Gas per on-chain Poseidon hash and its effect on Merkle insertion.
  - Total gas for shield, transfer and unshield.
  - USD at 1 / 5 / 20 gwei.
- **Circuit:** constraints for each shape, BN254 vs BLS (BabyJubJub vs Jubjub EdDSA cost).
- Run the **same harness on `main` (BN254)**. This also fills the empty baseline cells in `BENCHMARKS.md` §5.

**Exit:** a results table committed with commit SHAs, plus a one-page read-out: is BLS a usable D1 fallback?

**M7 results (2026-12-09): done.** Apple M3 (8 cores, 8 GB), Node 22.14.0, snarkjs 0.7.6, Foundry `prague`. Harnesses and raw outputs: armada-circuits `3d885b0` (`bls/bench/`, `bls/bench/results/`). Builds: BLS12-381 = circuits `v0.1.0-bls-dev`, POC `8f01b917`; BN254 = circuits `v0.1.0-dev`, POC `origin/main`. Median of 5 runs after one warm-up, each config and shape in a fresh process.

- **Constraints** (BLS has ≈½ the constraints as shipped only because circomlib's Poseidon keeps extra linear constraints under `--O1`; under `--O2` the one real gap is Jubjub EdDSA, about +2.2k):

  | Shape | BN254 as shipped (`--O1`) | BN254 `--O2` | BLS as shipped (`--O1`) | BLS `--O2` |
  |---|---|---|---|---|
  | 1×2 | 21,076 | 10,284 | 13,141 | 12,505 |
  | 2×2 | 31,306 | 15,051 | 18,001 | 17,272 |
  | 2×3 | 32,146 | 15,459 | 18,413 | 17,680 |
  | 8×4 | 94,099 | 44,421 | 47,952 | 46,642 |

- **Proving, desktop native** (snarkjs `fullProve`, witness generation included; median ms, min–max; peak RSS; download = zkey + wasm):

  | Shape | BN254 as shipped | BN254 `--O2` | BLS as shipped | BLS ÷ BN254 (shipped / `--O2`) |
  |---|---|---|---|---|
  | 1×2 | 974 (963–1,039), 587 MB, 13.5 MB | 667 (650–684), 526 MB, 9.7 MB | 1,567 (1,518–1,598), 569 MB, 16.7 MB | 1.6× / 2.3× |
  | 2×2 | 1,183 (1,158–1,283), 676 MB, 18.2 MB | 885 (851–996), 542 MB, 13.1 MB | 2,294 (2,277–2,477), 626 MB, 26.2 MB | 1.9× / 2.6× |
  | 2×3 | 1,212 (1,194–1,231), 674 MB, 18.6 MB | 889 (855–957), 564 MB, 13.5 MB | 2,335 (2,297–2,432), 647 MB, 26.7 MB | 1.9× / 2.6× |
  | 8×4 | 3,836 (3,609–3,882), 945 MB, 48.4 MB | 2,512 (2,460–2,562), 756 MB, 32.1 MB | 6,030 (5,900–6,074), 732 MB, 77.6 MB | 1.6× / 2.4× |

  BLS `--O2` is within noise of BLS as shipped (1×2 1,509 ms, 8×4 5,968 ms), so the as-shipped BLS artifacts are already the optimized ones. BLS zkeys are 2.4–2.8× the `--O2` BN254 zkeys (48-byte vs 32-byte field elements, and G2 points twice that). Peak memory is about the same.
- **Proving, desktop browser** (headless Chrome 158, snarkjs browser build, 8 threads; 3 runs, 1×2 and 8×4 only): within ≈10% of native for every config (BN254 shipped 1,056 / 4,194 ms; BN254 `--O2` 717 / 2,528; BLS 1,555 / 5,987). The browser adds no extra BLS penalty.
- **Native prover gap:** rapidsnark (the fast native prover BN254 apps use on mobile) is, as far as we know, BN254-only. BLS has no equivalent, so a mobile BLS wallet would need snarkjs-in-WebView or a new native prover. Phone measurements were out of scope.
- **`PrivacyPool.verify` gas** (Foundry, verifying key read from cold storage, real keys, the repo's real 1×2 proof points). The split is analytic: EIP-197 / EIP-2537 prices, 2,100 per cold VK slot, the rest is decode, memory copies and hashing:

  | Shape (inputs k) | BN254 total | BLS total | BLS ÷ BN254 | Pairing (BN / BLS) | MSM (BN / BLS) | VK SLOADs (BN / BLS) | Rest (BN / BLS) |
  |---|---|---|---|---|---|---|---|
  | 1×2 (5) | 319,350 | 415,801 | 1.30 | 181,000 / 168,100 | 30,750 / 46,215 | 58,800 / 113,400 | 48,800 / 88,086 |
  | 2×2 (6) | 332,673 | 437,470 | 1.32 | 181,000 / 168,100 | 36,900 / 54,375 | 63,000 / 121,800 | 51,773 / 93,195 |
  | 2×3 (7) | 346,185 | 459,160 | 1.33 | 181,000 / 168,100 | 43,050 / 62,367 | 67,200 / 130,200 | 54,935 / 98,493 |
  | 8×4 (14) | 439,668 | 607,383 | 1.38 | 181,000 / 168,100 | 86,100 / 115,791 | 96,600 / 189,000 | 75,968 / 134,492 |

  - Each extra public input costs ≈13.4k on BN254 and ≈21.3k on BLS (four storage slots per G1 point instead of two, plus G1MSM's higher per-point price).
  - The pairing is the one place BLS is cheaper (−12.9k).
  - **VK storage (register P3) explains 57% of the 1×2 gap** (+54.6k of +96.5k); doubled-size memory copies and decoding add most of the rest. A key compiled into bytecode (stretch S3) would remove 113k (1×2) to 189k (8×4) from BLS, and 59k to 97k from BN254.
- **On-chain Poseidon gas is identical on both curves:** T3 30,390 and T4 46,804 per call (warm; +2,515 for the first, cold call). The bytecode differs only in its constants: same rounds, same opcodes, same length, and `mulmod`/`addmod` cost the same for any modulus. Merkle insertion and shield commitment hashing therefore cost the same, so **shield gas is curve-independent** (shields carry no proof).
- **Transaction totals and USD.** BLS is measured (M5 per-shape sweep, Anvil). BN254 is *derived* from it by subtracting the measured verify difference and the extra calldata (the 512-byte proof costs ≈2.5k more calldata gas than 256 bytes). Everything else in a transact is the same code with the same gas. USD uses the M0 reading (2026-12-08, Chainlink ETH/USD $1,432.72):

  | Shape | BN254 (derived) | BLS (measured) | BLS extra | 1 gwei (BN / BLS) | 5 gwei | 20 gwei |
  |---|---|---|---|---|---|---|
  | 1×2 | 1,044,437 | 1,143,436 | +9.5% | $1.50 / $1.64 | $7.48 / $8.19 | $29.93 / $32.76 |
  | 2×2 | 1,109,836 | 1,217,181 | +9.7% | $1.59 / $1.74 | $7.95 / $8.72 | $31.80 / $34.88 |
  | 2×3 | 1,136,623 | 1,252,146 | +10.2% | $1.63 / $1.79 | $8.14 / $8.97 | $32.57 / $35.88 |
  | 8×4 | 1,403,088 | 1,573,351 | +12.1% | $2.01 / $2.25 | $10.05 / $11.27 | $40.20 / $45.08 |

  With verifying keys in bytecode on both curves (S3), the 1×2 gap shrinks to ≈+4.5%. Calldata per 1×2 transfer: 2,148 B (BLS) vs ≈1,892 B (BN254); proof 512 B vs 256 B.
- **Sepolia vs Anvil gap (register B4): not BLS-related.** Measured on both chains: `verify()` costs the same (405,516 Sepolia vs 409,391 Anvil), and Poseidon is slightly cheaper on Sepolia. The gap is storage writes. Sepolia's Amsterdam upgrade (activated at timestamp 1791294816, 2026-10-06; not yet scheduled for mainnet) prices a write to a fresh storage slot about 83k higher: a minimal fresh-slot `SSTORE` transaction estimates at 126,610 gas on Sepolia vs 43,609 on Anvil. A transact writes fresh slots for nullifiers, the new root and Merkle nodes, which accounts for the +0.36–0.40M (1×2) to +1.0M (8×4) differences. It affects BN254 equally. **Quote mainnet costs from Anvil/Foundry numbers, and re-check them once mainnet adopts the same pricing.**
- **Wallet-sync hashing (register S1)** (Node, hashes per second, t=3 / t=4):
  - BLS TypeScript Poseidon: 6.1k / 3.9k.
  - BN254 circomlibjs (JS): 7.8k / 6.1k.
  - BN254 poseidon-hash-wasm (the stock engine's default): 15.7k / 12.1k.

  The Merkle rebuild costs about one t=3 hash per leaf when leaves arrive in batches. A first sync of 100k leaves therefore spends ≈16 s hashing on BLS-TS vs ≈6 s on BN254-wasm, plus one t=4 hash per shield commitment. This measures hashing only, not end-to-end sync. Note decryption (curve25519 viewing keys) is unchanged between the branches. A wasm Poseidon (S1) should close the gap.
- **Read-out: is BLS12-381 a usable D1 fallback?** On performance, yes:
  - Proving is 1.6–1.9× slower than today's shipped BN254 artifacts (2.3–2.6× slower than BN254 recompiled with `--O2`), about 1.5 s for a 1×2 on a laptop, in Node or the browser.
  - Downloads are ≈1.2–1.6× today's (1.7–2.4× an `--O2` BN254 build).
  - A transfer costs ≈10–12% more gas, mostly VK storage that S3 can remove.
  - The blockers are not performance: the curve is not post-quantum (B2), mobile has no fast native prover, and MPC custody and hardware wallets don't support Jubjub (B3). These are the inputs #662 needs.

### Stretch
- **S1:** OP Sepolia client (new field constant, redeploy, link) and a cross-chain shield/unshield.
  - **Done locally (2026-12-09, poc `8dc7f49a`).**
  - **Relayer:** boots from an `@armada/sdk` identity via `relayer/modules/armada-identity.ts`, which keeps the stock wallet's boot checks (mnemonic, `BROADCASTER_RAILGUN_ADDRESS` cross-check). The gasless and redeem fee verifiers recompute the fee-note npk with the SDK's BLS12-381 `reconstructShieldNpk`. Relayer tests: 205 pass.
  - **`scripts/capture/e2e-bls-xchain.ts` passes** against the relayer in mock CCTP mode:
    - client → hub `crossChainShield` 5 USDC, delivered by the relayer, 4.975 USDC visible to the hub wallet;
    - hub → client `atomicCrossChainUnshield` 2 USDC with a real proof binding (recipient, domain, maxFee): shape 1×2, 1,309,535 gas, 3.2 s to prove, delivered to the client-chain recipient in about 3 s.
  - The client contracts needed no change. For Sepolia: deploy client(s) with the hub and run the relayer with `CCTP_MODE=real` (Iris).
- **S2:** *(dropped 2026-12-08: a scripted demo is enough)* armada-interface pointed at the `bls1` instance.
- **S3:** per-shape verifier contracts with VK constants baked in (possibly built from the codeberg generator, after vetting it) as an optimized gas variant.
- **S4:** wasm or Rust Poseidon for the SDK, if TS hashing slows sync or proving.
- **S6 (added 2026-12-09): yield with real proofs. Done** (poc `cc164980`, local). `e2e-bls.ts` sections [5] and [6], armada SDK only:
  - **lend:** `lendAndShield` takes Carol's shielded USDC into a shielded vault-share note. The proof binds the re-shield destination through `encodeYieldDepositBinding`. Shape 1×2, 2,087,858 gas, 2.0 s to prove.
  - **redeem:** `redeemAndShield` takes shares back to shielded USDC, with a 0.01 USDC contract-side fee note to a relayer 0zk (`encodeYieldRedeemBinding`). Shape 1×1, 1,599,388 gas, 1.8 s to prove.
  - Checks: Carol's share note equals the shares the adapter minted, and her proceeds plus the fee equal the vault's payout (from the adapter's own events). The relayer's fee note is visible to its wallet.
  - The vault's first deposit permanently locks 1 ayUSDC (#365, first-depositor inflation defence), so a first lend of 3 USDC yields 2 shares. That is intended.
- **S5:** SALT feasibility note: FROST over Jubjub (ZF `reddsa` has FROST(Jubjub, BLAKE2b-512)), and what changes would be needed for EdDSA-*Poseidon* over Jubjub.

---

## 4. Sequencing

```
M0 ─► M1 ─┬─► M2 (circuits) ───────┐
          ├─► M3 (contracts) ──────┼─► M5 (local E2E) ─► M6 (Sepolia) ─► M7 read-out
          └─► M4 (SDK) ────────────┘          ▲
                M7 harness (from M3) ─────────┘
```

| | Agent-days | Calendar (one human reviewing, agents in parallel) |
|---|---|---|
| Core, M0–M7 | about 43–67 | **about 6–9 weeks.** Critical path: M0 → M1 → M4 (longest of M2/M3/M4) → M5 → M6 → M7 |
| Stretch S1, S3–S5 | about 8–15 | +1.5–2.5 weeks |

For comparison, PLAN §1's "2–3 months plus audit" is the *production* port: a ceremony, SALT, the interface, hardening. This demo skips those.

---

## 5. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Forked circomlib templates are subtly unsound (`CompConstant`/`AliasCheck` at 255 bits, Jubjub scalar-multiplication windows) | Forged spends (demo only) | Negative tests in M2, circomspect, line-by-line review, `TODO: audit` markers. Fallback: hash-only authorization (B2) |
| snarkjs's BLS12-381 path is less exercised (zkey or vkey export bugs) | Lost days | M0 spike; differential against arkworks verification |
| Proving is slower on BLS (bigger field) and has no rapidsnark | Weak mobile numbers | Report it honestly; note that a native BLS prover (arkworks/gnark) is a separate project |
| VK storage SLOADs inflate verify gas | Penalizes BLS unfairly | Report the split; S3 variant |
| ~~Foundry won't run the precompiles with solc 0.8.17~~ | — | **Resolved in M0:** works with `evm_version = "prague"` |
| ~~Halmos can't model EIP-2537~~ | — | **Resolved in M0:** none of the three Halmos targets (`HalmosAllocation`, `HalmosCheckpoint`, `HalmosFee`) touch the pool or verifier |
| Demo branches drift from `main` | Painful rebase | Rebase each milestone. The contract diff is confined to privacy-pool/ |
| The advisory's details also weaken BLS12-381 | Demo value drops | It's a D1 input, not a launch path. Stop if that happens |
| Mixing BN254 and BLS artifacts, addresses or manifests | Confusing failures | Separate instance name, separate release tag, loud backend failure (M5.2) |
| Team alignment (D1 already decided) | Wasted effort | Sign-off on #662 before M1; M0 is cheap enough to run first if wanted |

---

## 6. Verification (a milestone is done only when its evidence exists)

| Milestone | Evidence |
|---|---|
| M0 | Toy proof verify tx on Sepolia; gas numbers; ptau time and memory |
| M1 | `bls-vectors.json` reproduced byte for byte by a second implementation |
| M2 | Release tag plus `SHA256SUMS`; CI log; constraint table; negative-test list |
| M3 | Forge (`bls` profile), Hardhat and Halmos logs; per-shape gas table |
| M4 | SDK test log; SDK proof verifies under snarkjs and on Anvil |
| M5 | Local `e2e-bls.ts` log covering all 19 shapes; check that the pool bytecode is not the bypass contract |
| M6 | Sepolia tx hashes and Etherscan-verified contracts |
| M7 | Benchmark table with commit SHAs and hardware (second-machine re-run dropped 2026-12-09) |

---

## 7. Open questions
1. Is the team OK spending on this given D1? Post on #662 first?

Resolved 2026-12-08: scripted demo only (no interface); cross-chain is stretch S1; this plan lives in the POC's `.claude/` folder on the demo branch `feature/674-bls12-381-demo`, next to the work it tracks.
