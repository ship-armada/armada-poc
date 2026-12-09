# BLS12-381 Demo: Shortcuts to Fix Before Production

*Living register for armada-poc#674. Started 2026-12-09. Companion to `PLAN_BLS12_381_DEMO.md`.*

Every shortcut, stub, placeholder, simplifying assumption or non-production-grade choice in the BLS12-381 demo goes here. Update it whenever one is added, removed or changed. Nothing listed here may reach production until its row is closed.

**Repos and branches** (all demo branches, never merged to `main`):
- armada-circuits `feature/bls12-381` (**circ**)
- armada-sdk `feature/bls12-381` (**sdk**)
- armada-poc `feature/674-bls12-381-demo` (**poc**)

**Status:** `open` · `fixed` (with commit) · `accepted` (deliberately kept, with the reason).

## Cryptography and trusted setup

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| C1 | circ | **UNSAFE trusted setup.** Phase 1 is a self-generated 2^17 BLS12-381 powers-of-tau with one random contribution (sha256 `e4d648b5…06ed`). Phase 2 is one dev contribution per circuit. Non-reproducible. Release `v0.1.0-bls-dev`. | A multi-party ceremony: either a BLS12-381 phase 1 (run our own, or convert an existing public one; feasibility unverified) or phase 2 for all 19 shapes. The ceremony tool (`tool/src/snark.ts`) is BN254-only and must be ported. | open |
| C2 | circ | The Poseidon MDS subspace-trail checks (hadeshash `algorithm_1..3`, which need Sage) are not ported. The first Grain candidate is accepted. Reference-confirmed only for t = 3 and 5. | Run or port the checks for all 16 widths; regenerate any width that fails (this changes constants everywhere). | open |
| C3 | circ | Poseidon round numbers come from hadeshash `calc_round_numbers.py` (128-bit, x^5, circomlib rounding) with no newer-attack margin and no review. | Cryptographer review of the parameters, including post-2023 algebraic attacks. | open |
| C4 | circ | EdDSA and key choices made in M1: BLAKE2b-512 instead of BLAKE-512; HMAC domain `"jubjub seed"`; Base8 = 8 × the `@noble/curves` Jubjub base point (provenance not independently verified); nullifying-key preimage reduced mod r. | Cryptographer review of each choice; document the generator's provenance (nothing-up-my-sleeve). | open |
| C5 | circ | The "independent" Python implementation was written by the same author as the JS reference. Errors common to both remain possible. Mitigated by external anchors (circomlib, hadeshash, noble). | An independent implementation or review by a second party. | open |

## Circuits

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| K1 | circ | New, unaudited templates in `src/lib/bls/`: the 255-bit `GreaterThanConstBits` / `AliasCheck`, Jubjub add / dbl / check, double-and-add scalar multiplication, `EdDSAPoseidonVerifier`. | Specialist circuit audit. | open |
| K2 | circ | Negative tests run through the witness generator (constraints fire on honestly computed hints). There are no forged-witness (R1CS-level) tests, no constraint-mutation testing and no formal verification. | Constraint mutation testing (every constraint load-bearing), forged-witness tests, and formal tools where practical. | open |
| K3 | circ | circomspect findings (`<--` hints, `JubjubAdd` division, small-width `Num2Bits`) were accepted by the author's reasoning (`BLS_PRIMITIVES.md` §13). | Independent review of each accepted finding. | open |
| K4 | circ (pre-existing on `main`) | `docs/PRIMITIVES.md` and `docs/SPEC.md` contradict `Transact.circom` (2-input Poseidon everywhere, signature over `boundParamsHash`, an "Adapt" constraint). | Fix the docs, or file an issue in armada-circuits. | open |

## Contracts

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| P1 | poc | The consensus-critical types (`PoolTypes`, `SnarkTypes`, `ZERO_VALUE`) were changed in place on the demo branch. | Decide between a parallel contract set and replacing the BN254 pool; full review under the "do not modify without discussion" rule. | open |
| P2 | poc | The verifier forwarded each EIP-2537 precompile exactly its current gas price. A future repricing would brick every `transact` in the immutable pool. | Forward remaining gas (as the BN254 verifier did). | **fixed** poc `7cc82f38`: each call forwards the remaining gas. Trade-off: a malformed proof burns the gas forwarded to the failing precompile, which only costs its submitter. `test_verificationIndependentOfGasBudget` replaces the cheap-failure test. Local e2e re-run passes. |
| P3 | poc | `PrivacyPool.verify` with the key from storage costs 416k gas against 319k for BN254 (1×2; 607k vs 440k for 8×4, M7 harness): each BLS point takes twice the storage slots. VK SLOADs are 113k–189k of the BLS total and 57% of the 1×2 gap; they put ≈+10–12% on a transfer instead of ≈+4.5%. | Verifying keys in bytecode (stretch S3) or SSTORE2-style storage. | open |
| P4 | poc | The contract golden-vector corpus (`test-foundry/fixtures/contract-vectors*`) and `replay-check` are still BN254. | Regenerate the corpus with BLS12-381 data. | open |
| P5 | poc | Docs are partly updated: `specs/PRIVACY_POOL_CONTRACT.md` has a banner and edited rows, but `specs/TX_SIGNING.md`, `specs/CONTRACT_REWRITE_DEVIATIONS.md`, `specs/ARMADA_SDK.md` and `CLAUDE.md` still describe BN254. | Full docs pass. | open |
| P6 | poc | Halmos: the full run (including invariant suites) has never finished. 6 targeted checks time out at 60 s (same on `main` with `london`). | Tune or split the Halmos suites so the full run completes. | open |
| P7 | poc | The codeberg BLS12-381 verifier comparison (optional) was not run. The verifier is checked against snarkjs only. | Differential against a second verifier (e.g. arkworks) on many valid and invalid proofs (PLAN §8: ≥10,000). | open |
| P8 | poc | Foundry runs `evm_version = "prague"` for every test on the branch. | Confirm no gas-sensitive test or invariant changes meaning under Prague. | open |

## SDK

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| S1 | sdk | Poseidon is pure TypeScript (`vendor/.../utils/bls/poseidon.ts`): 6.1k hashes/s (t=3), against 15.7k for the old BN254 wasm and 7.8k for circomlibjs (M7). Hashing for a first sync of 100k leaves takes ≈16 s against ≈6 s; hundreds of thousands of leaves would take minutes. | A Rust/wasm Poseidon with our parameters behind the single wrapper `utils/poseidon.ts`, with a differential against the TS version (≈2–3 days). Plan stretch S4. | open |
| S2 | sdk | The `utils/poseidon.ts` wrapper silently reduces inputs mod r (parity with the BN254 wasm). That can mask callers passing non-canonical values. | Reduce explicitly only where the spec requires it (nullifying-key preimage); reject everything else. | open |
| S3 | sdk | Misleading names: the vendored `Babyjubjub` class (now Jubjub), `assertValidBabyJubjubPublicKey`, plus comments and errors. | Curve-neutral or accurate names. | **fixed** sdk `841094e5`: `SpendingCurve` (vendor `key-derivation/spending-curve.ts`), `assertValidSpendingPublicKey`. No aliases kept, since only the SDK used them. POC re-pinned (`f1c1070f`). |
| S4 | sdk | The branch is cut from the POC's pinned commit `555621f4` and is 41 commits behind armada-sdk `main`. | Rebase onto current `main`. | open |
| S5 | sdk | Regenerating the vectors dropped BN254-only coverage: the on-chain Merkle cross-check, the testnet address cross-check, and the captured real-proof transaction vector. No SDK test covers a full transaction with a real BLS12-381 proof (only the one-off M4 script and the POC e2e). | A committed SDK test with a real BLS12-381 transaction vector. | open |
| S6 | sdk | Proving is snarkjs only. As far as known, rapidsnark is BN254-only, so there is no native BLS12-381 prover. Mobile proving through snarkjs is extrapolated (≈6–15 s for 1×2), not measured. | Measure on phones (M7). If too slow, a native prover module (arkworks Groth16 BLS12-381 + circom native witness + mobile bindings; check mopro). | open |
| S7 | sdk | `browserify-aes` became a direct dependency after circomlibjs was dropped, and is bundled into the browser build (still ≈8 MB). | Review the dependency or replace it with `@noble/ciphers`. | open |
| S8 | sdk | `SPEC.md` and `README.md` only have a BLS banner; the body still describes BN254 throughout. | Full docs pass. | open |
| S9 | sdk | The SDK's sync isn't robust to load-balanced public RPCs. On Sepolia it threw `ROOT_MISMATCH` (local root ahead of the backend that served `rootHistory`) and `eth_getLogs … beyond current head` (log query past a lagging backend's head). The e2e scripts retry and re-poll (`syncWithRetry` / `syncUntil` in `scripts/capture/e2e-bls*.ts`). | The SDK should clamp scans to the serving node's head, retry these transient errors, and pin root checks to the scanned block. | open |

## POC integration and coverage

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| I1 | poc | The stock Railgun engine is disabled (`lib/sdk/init.ts` throws). ~~Relayer boot~~ is ported (poc `8dc7f49a`: `relayer/modules/armada-identity.ts`; gasless/redeem verifiers use the SDK's `reconstructShieldNpk`). Still on the stock engine and unusable on the branch: `relayer/modules/railgun-wallet.ts` (now unused), stock capture / e2e scripts, `scripts/derive_relayer_railgun_address.ts`, the `lib/sdk` stock helpers. **relayer-v2 (separate repo, the production target) is not ported.** | Port relayer-v2; remove or port the remaining stock tooling. | open (POC relayer ported) |
| I2 | poc | ~~The relayer cannot start on this branch~~: fixed for the POC relayer (poc `8dc7f49a`). CCTP relay is verified both directions locally (mock mode) and on Sepolia ⇄ OP Sepolia in Iris (real CCTP) mode (M6). **Not yet exercised:** relayed `/relay` submissions with a broadcaster fee, and gasless shield relay. | E2E through `/relay` with fees. | open (relay path untested) |
| I3 | poc | `e2e-bls.ts` is narrow: self-submitted (no relayer), broadcaster fee 0 (fee-verification path not exercised), `MemoryStorageAdapter`, fixed test seeds, small amounts. | E2E through the relayer with fees, persistent storage, and realistic amounts and tree sizes. | open |
| I4 | poc | Never exercised with real BLS12-381 proofs: ~~yield lend / redeem~~ (done in S6, poc `cc164980`, local), gasless shield, ~~cross-chain shield and unshield~~ (done in S1, poc `8dc7f49a`, local), relayer fee verification (the relayer-side broadcaster fee; the yield redeem's contract-side fee note *is* exercised). Hardhat covers the rest with `PrivacyPoolProofBypass`. | Real-proof e2e for each remaining path. | open (yield done) |
| I5 | poc | `scripts/fetch-circuits.sh` is pinned to the UNSAFE `v0.1.0-bls-dev` release (453 MB tarball). | Pin to the ceremony release (C1); a hosting plan for browser artifact downloads. | open |
| I6 | poc | The secrets-hook `ALLOWED_FILES` gained public-data entries (Poseidon bytecode, field-modulus files, BLS keyset test vectors, the relayer identity test's public test mnemonics). | Re-check the entries if the branch is ever merged. | accepted (public data) |
| I7 | poc | Testnet demo plumbing: ~~the `bls1` manifests are not published~~: published to armada-deployments branch `bls12-381-demo` ([`testnet/bls1`](https://github.com/ship-armada/armada-deployments/tree/bls12-381-demo/testnet/bls1); branch only, since they work only with the demo branches). The registry layout (`<chain>/<component>.json`) differs from the flat names the POC scripts read, so the instance README has a copy-back step. The relayer ran locally on a throwaway key (workspace `.context/bls-relayer.key`, funded 0.02 ETH per chain). The e2e scripts use the deployer for every role on Sepolia. | Production relayer key management (not the deployer, not a local file). | open (manifests published) |
| I8 | poc (pre-existing) | Relayer state (`relayer/state/cursor-<role>.json`) is keyed by chain *role*, not network or instance. Switching a checkout from local to Sepolia makes the relayer resume Sepolia scans from local block numbers. The local state was moved to `relayer/state/_local-backup-*` before the Sepolia run. | Namespace relayer state by chain ID (and instance). | open |

## Benchmarks and strategy

| ID | Where | Shortcut | What production needs | Status |
|---|---|---|---|---|
| B1 | all | No like-for-like BN254 baseline yet. BLS circuits have ≈½ the constraints because of the Poseidon template under `--O1`, not the curve. | M7: compile BN254 with `--O2` or with the same Poseidon template; measure both the same way. | fixed (M7, circuits `3d885b0`: both curves benchmarked as shipped and under `--O2`) |
| B2 | strategy | BLS12-381 is not post-quantum (stored ciphertexts are harvest-now-decrypt-later exposed), and the BN254 advisory's technique may also affect it (#662, D1). | A strategic decision (#662). Not fixable in code. | open |
| B3 | strategy | SALT MPC custody (threshold EdDSA) and hardware wallets do not support Jubjub EdDSA-Poseidon. | A FROST variant over Jubjub with a Poseidon challenge; check hardware-wallet support (stretch S5). | open |
| B4 | all | Gas on Sepolia is consistently higher than on Anvil for the same operations (8×4 transact 2.59M vs 1.63M; 1×2 1.54M vs 1.18M; yield redeem 2.55M vs 1.60M). **Cause (M7):** Sepolia's Amsterdam upgrade (live since 2026-10-06, not yet on mainnet) prices a write to a fresh storage slot ≈83k higher (fresh-slot `SSTORE` tx 126,610 vs 43,609 gas). `verify` and Poseidon cost the same on both chains. Not BLS-related; BN254 is affected equally. | Quote mainnet costs from Anvil/Foundry numbers; re-check them once mainnet adopts the same pricing. | accepted (explained; not a code shortcut) |

## Change log

| Date | Change |
|---|---|
| 2026-12-09 | Register created from the M0–M5 review. P2 and S3 being fixed now; S1 recorded for later. |
| 2026-12-09 | M6: `bls1` deployed to Sepolia + OP Sepolia; e2e and cross-chain e2e pass on testnets. Added S9 (SDK RPC robustness), I7 (testnet plumbing), I8 (relayer state keying), B4 (Sepolia vs Anvil gas). |
| 2026-12-09 | Relayer ported to an @armada/sdk identity; cross-chain shield + unshield verified locally (S1, poc `8dc7f49a`). I1 / I2 / I4 narrowed; I6 extended. |
| 2026-12-09 | Yield lend/redeem exercised with real proofs (S6, poc `cc164980`); I4 narrowed. |
| 2026-12-09 | P2 fixed (poc `7cc82f38`). S3 fixed (sdk `841094e5`; POC pin `f1c1070f`). Local e2e re-run on both: all 19 shapes pass, gas unchanged (1×2 transfer 1.18M, 8×4 1.57M). |
| 2026-12-09 | M7 benchmarks (circuits `3d885b0`): B1 fixed (like-for-like baseline); B4 explained (Sepolia storage-write pricing) and accepted; P3 and S1 quantified. |
| 2026-12-09 | `bls1` manifests published to armada-deployments branch `bls12-381-demo` (I7 narrowed). I2 corrected: Iris mode was exercised in M6. |
