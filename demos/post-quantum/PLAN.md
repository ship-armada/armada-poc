# Post-Quantum Armada: Plan

*Living document. Last updated 2026-12-07. Progress log: §9. Demo detail: `DEMO_PLAN.md`. Benchmarks: `BENCHMARKS.md`. Background research: `BACKGROUND.md`.*

---

## 1. Direction (decided 2026-12-06)

- **Build the post-quantum pool as Armada's shielded pool.**
- **Don't launch the current Groth16/BN254 pool on mainnet.** The Ethereum Foundation [advised on 2026-12-06](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that BN254 should be treated as insecure even against classical attackers.
- **Don't port to BLS12-381.** It would work if that curve holds up, but it costs roughly 2–3 months plus an audit for a pool that still isn't post-quantum.
- **First deliverable:** a testnet demo of the post-quantum pool, **benchmarked against today's pool**, to see how it performs before committing to production.

Why post-quantum rather than a curve swap:
- **Harvest now, decrypt later.** Encrypted notes posted on-chain can be stored today and decrypted by a future quantum computer. Nothing can undo that.
- **Curves keep moving.** The BN254 advisory came without warning or technical detail. A hash-based proof system removes the whole class of curve assumptions from the pool.

## 2. What replaces what

| Today | Problem | Post-quantum replacement |
|---|---|---|
| Groth16 proofs over BN254, on-chain pairing verifier, per-circuit trusted setup | BN254 is to be treated as insecure now; any pairing curve falls to a quantum computer | **Hash-based STARK** with a Solidity verifier. No curve, no trusted setup |
| BabyJubJub EdDSA spend authorization | Built on BN254's field (status unknown after the advisory); falls to a quantum computer | **Hash-only authorization:** the proof shows knowledge of the spending secret and is bound to the transaction |
| Poseidon over BN254's field for commitments, nullifiers, Merkle tree | Tied to the old proof system's field | A hash chosen with the new proof system (no Poseidon2), digests ≥256 bits |
| Curve25519 ECDH note encryption | Falls to a quantum computer; ciphertexts are public forever | **Hybrid ML-KEM-1024 + ECDH**, AES-256-GCM (`NOTE_ENCRYPTION_V2_SPEC.md`) |
| Shield key derived from an Ethereum signature over a fixed message | A quantum attacker can re-create it and unmask recipients | Fresh randomness + KEM |
| Ethereum transaction signing, CCTP attestations | Classical | Out of scope: follow Ethereum and Circle |

## 3. Facts from today's code that shape the design

| Fact | Where | Consequence for the PQ pool |
|---|---|---|
| Pool modules are fixed at `initialize`; `VerifyingKey` is Groth16-shaped | `contracts/privacy-pool/PrivacyPool.sol`, `types/PoolTypes.sol` | The PQ pool is a **new set of contracts**, not an upgrade. It keeps the same immutability principle (#55, #79) |
| `contracts/privacy-pool/types/` is "do not modify without discussion" | `CLAUDE.md` | PQ contracts live in their own directory and don't touch the classical pool's types |
| Shield key comes from an Ethereum signature; the receiver's viewing key is encrypted under it | SDK `@railgun-community/engine` `note/shield-note.js` | Removed. See `NOTE_ENCRYPTION_V2_SPEC.md` §3 and §8 |
| The nullifying key and annotation data are keyed by a hashed seed, not by a curve point | SDK `wallet/abstract-wallet.js`, `note/memo.js` | The same idea carries over: every key is derived by hashing from the mnemonic |
| `PrivacyPoolClient` on client chains points at the hub | `PrivacyPool.sol`, `PrivacyPoolClient.sol` | Client chains point at the PQ hub pool |
| SALT MPC custody co-signs with threshold EdDSA-BabyJubJub | `multi-party-schnorr` | No signature is left to co-sign. Needs a new design (D6) |
| 19 fixed circuit shapes (inputs × outputs), each with its own keys | armada-circuits `src/main/` | A STARK needs no per-shape setup. The shapes stay as the benchmark matrix |

## 4. Decisions

| # | Decision | Status | Choice / recommendation |
|---|---|---|---|
| **D1** | Path | **Decided (coax1d, 2026-12-06)** | PQ pool only. Demo and benchmarks first. No BN254 mainnet pool; BLS12-381 not pursued. Revisit BLS12-381 only if the benchmarks show the PQ pool isn't usable **and** the advisory's details clear that curve. Core team to be informed |
| **D2** | KEM parameters | **Decided: ML-KEM-1024**, hybrid | Stored ciphertexts can never be upgraded, so take the larger margin |
| **D3** | Proof stack | Open, decided in Demo-0 | Must meet the six requirements in `DEMO_PLAN.md` §2, including zero-knowledge. Lead: Plonky3, with WHIR or with FRI in its hiding mode |
| **D4** | Hash | Open, tied to D3 | Original Poseidon over the STARK's field, or Keccak/SHA-256. No Poseidon2. Digests ≥256 bits |
| **D5** | On-chain verification in production | Open, informed by the benchmarks | Direct verification per transaction, or batching many transactions under one proof with a permissionless direct fallback, or deploying the hub where gas is cheaper |
| **D6** | Spend authorization for MPC custody and hardware wallets | Open (research) | Lead option: hash-based one-time signatures checked inside the proof, which also gives a hidden k-of-n multisig. The earlier stopgap of keeping threshold EdDSA is doubtful: BabyJubJub sits on BN254's field |
| **D7** | Address and key format | Open | Short address carrying a hash of the ML-KEM key, plus a key directory |
| **D8** | Verifier governance | Open | A STARK has no ceremony keys, but someone still controls the verifier contract and its parameters. Same question as today's verification-key governance (related: #349). Lean: immutable verifier, new pool for upgrades |

## 5. Execution

### Phase 1: testnet demo and benchmarks (now)

Milestones Demo-0 to Demo-5 in `DEMO_PLAN.md`. About 2.5–4 months, ≈60–100 agent-days. Demo-0 is the gate.

Benchmarks run alongside every milestone and are reported in `BENCHMARKS.md`:
- prover time and memory on desktop, browser and phone;
- proof size and number of transactions;
- verification gas and cost per transfer;
- all compared with today's Groth16 pool.

### Phase 2: go / no-go on the benchmarks

Proposed criteria, to confirm before Demo-2:
- proof generation is usable on a phone;
- a transfer fits Ethereum's per-transaction limits;
- cost per transfer is acceptable, directly or with batching (D5).

If the criteria aren't met: tune parameters, change stack, or revisit D1.

### Phase 3: production

| Step | Work | Calendar |
|---|---|---|
| P1 | Production spec and deviation register (every behaviour of today's pool mapped or deliberately changed) | 3–4 wks |
| P2 | Circuits and prover hardened; all shapes | 2–3 mo |
| P3 | Verifier hardened; batching if D5 needs it | 1–3 mo (parallel) |
| P4 | Pool contracts, fees, yield adapters, CCTP clients, compliance features with hashes only | 1–2 mo |
| P5 | SDK, interface, relayer; client-side proving | 1–2 mo (overlaps) |
| P6 | Audits: proof system and verifier (specialist), contracts, SDK crypto | 2–4 mo |
| P7 | Mainnet launch with deposit caps | rolling |

About 6–11 months after the demo. Audits and decisions take longer than the build.

## 6. Risks

- **Verification cost on Ethereum.** Research verifiers report millions of gas per proof, against a few hundred thousand for Groth16. Batching or a cheaper hub chain may be needed (D5).
- **Ethereum's per-transaction limits:** 128 KB, 16.7M gas, 24 KB of bytecode.
- **Zero-knowledge.** Many STARK stacks don't hide the witness by default. This is a hard requirement.
- **Client-side proving speed.** Handing proving to a server would expose the user's secrets.
- **No existing stack meets every requirement.** Demo-0 has to close the gap.
- **Lattice cryptanalysis is moving** (quantum algorithm against module lattices, around 2026-12-01). Mitigations: hybrid KEM, the 1024 parameter set, versioned envelopes.
- **Hash choice.** Poseidon2 held up worse than hoped; Ethereum's L1 moved to SHA/BLAKE.
- **MPC custody and hardware wallets** (D6).
- **Audit lead time**, and few auditors for hash-based verifiers in Solidity.
- **Compliance features** (viewing-key disclosure) need rebuilding with hashes only.

## 7. Out of scope

- Ethereum account, Safe and governance signatures (secp256k1): follow Ethereum's account-abstraction and PQ-signature roadmap.
- CCTP attestations (Circle).
- USDC permit / EIP-3009 gasless shields.
- Armada Signer beyond pool spend authorization.

## 8. Verification plan

Rules for every step:
- A step is **done only when its evidence exists**: a test run, vector file, benchmark report or review that someone other than the author can re-run or read.
- Record evidence in §10.
- **No `testingMode` or proof bypass** in any run that claims to cover proof-gated paths.

Demo milestones: `DEMO_PLAN.md` §4. Benchmark method: `BENCHMARKS.md` §4.

| Step | Done when | How it's verified |
|---|---|---|
| D3/D4 stack and hash | Demo-0 report chooses | Benchmarks re-run on a second machine within ±20%. Soundness from **proven bounds only**. Written check against the six stack requirements |
| D5 verification | Design chosen from benchmark data | Single-proof gas measured on a fork, under the 16.7M cap. If batching: operator offline → direct path still works |
| D6 authorization | Option chosen with measured in-proof cost | Spike per option; SALT team confirms compatibility |
| D7 address format | Spec + vectors | Two implementations encode and decode byte-for-byte; key directory reviewed for linkability |
| Encryption spec (A1) | Checklist passes; two implementations agree | Checklist R1–R7 in the spec; 1–2 day external crypto review including the hybrid combiner; byte-identical vectors from two independent implementations |
| P1 spec | Frozen | External cryptographer review; deviation register; threat model |
| P2 circuits | Complete | Differential against today's circuit on the golden-vector scenarios; **constraint mutation testing** (every constraint is load-bearing); fuzzed witnesses; independent audit |
| P3 verifier | Complete | **Differential against the native verifier on ≥10,000 valid and invalid proofs**: 100% agreement; gas under the cap |
| P4 contracts | Complete | Forge, Halmos and invariant suites with real proofs; testnet deployment on every client chain |
| P5 SDK | Complete | NIST ACVP tests for ML-KEM-1024; end-to-end on the device matrix within the proving budget |
| P6 audits | Closed | Every finding fixed and re-checked, or accepted in writing |
| P7 launch | Live | Testnet dress rehearsal; mainnet canary with deposit caps; monitoring |

## 9. Progress log

| Date | What happened |
|---|---|
| 2026-12-03 | Mapped every cryptographic piece of Armada to its post-quantum replacement |
| 2026-12-04 | First plan and verification plan. Encryption spec draft 0.1. Decided ML-KEM-1024. Decided to demo on testnet first |
| 2026-12-05 | Stack desk research: six requirements; Plonky3 with WHIR or hiding FRI as lead; StarkWare's existing Solidity verifier rejected (elliptic-curve program hash, 160-bit digests) |
| 2026-12-06 | Ethereum Foundation BN254 advisory. **Direction decided: PQ pool only, no BN254 mainnet pool, BLS12-381 not pursued, benchmark the PQ pool.** Plan rewritten as a single track; `BENCHMARKS.md` added |
| 2026-12-07 | Go-ahead given for the plan. Confirmed that Plonky3's zero-knowledge FRI code exists and that its deadlock bug was fixed on 2026-10-10 (PR #2368, merge date checked against the GitHub API). Re-read the BN254 advisory: wording as quoted in §1; it gives no attack, security level, replacement curve or timeline. Scanned `contracts/` on `main` (`a1eb177`, 2026-12-04): BN254, pairing and SNARK code appears only under `privacy-pool/`, `yield/` and `test/`, so the Launch 1 contracts (crowdfund, governance, fees, CCTP) don't use the curve. Whether WHIR has a zero-knowledge mode is still unconfirmed. No code has been built or run yet |

**Next:** Demo-0 (stack spike with on-chain verification on Sepolia, first benchmark numbers).

## 10. Evidence log

| Step | Evidence | Date | Verified by |
|---|---|---|---|
| Encryption spec (A1), draft 0.1 | `NOTE_ENCRYPTION_V2_SPEC.md` | 2026-12-04 | not yet reviewed |
| D3 desk research | `DEMO_PLAN.md` §2 | 2026-12-05 | web sources only; nothing run |
| Launch 1 contracts don't use BN254 | `git grep -i -E 'bn254\|alt_bn128\|pairing\|snark\|groth\|poseidon\|babyjub\|eddsa\|verifyProof\|VerifyingKey'` over `contracts/` at `main` `a1eb177`: matches only in `privacy-pool/` (15 files), `yield/` (2), `test/` (2, a comment each); no raw calls to precompiles 0x06–0x08 elsewhere | 2026-12-07 | source scan only; deployed bytecode not checked |

## Appendix: shelved

Kept for the record; none of it is being worked on.

- **Classical-pool items**, needed only if a classical pool launches:
  - a variable-length `ShieldCiphertext` in the classical pool;
  - exit hooks (timelocked freeze, set-once migration target, outflow rate limit);
  - a rule that the spending public key is never published;
  - a migration circuit for moving old notes.
- **BLS12-381 interim pool:**
  - Groth16 with the EIP-2537 precompiles;
  - new field for the circuits and Poseidon, Jubjub in place of BabyJubJub, a new verifier, a new ceremony, SDK and MPC changes.
