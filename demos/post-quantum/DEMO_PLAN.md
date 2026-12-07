# Post-Quantum Armada: Testnet Demo Plan

*Living document. Last updated 2026-12-07. Phase 1 of `PLAN.md` §5 and the current priority.*

---

> **2026-12-06:** the Ethereum Foundation advised that BN254, the curve under today's Groth16 pool, should be treated as insecure even against classical attackers. The direction is now the post-quantum pool only (`PLAN.md` §1). This demo is its prototype, and its benchmarks decide whether it's usable.

## 1. Goal

A **post-quantum version of the shielded pool running on a testnet**, demoing the same flows as today's Sepolia shielded-pool demo: shield, private transfer, unshield. CCTP shield-in is a stretch goal.

A second deliverable carries equal weight: **benchmarks against today's Groth16 pool** (`BENCHMARKS.md`), recorded at every milestone.

"Post-quantum" here means **every step on the privacy path rests on hashes or lattices**:

| Piece | Today's demo | PQ demo |
|---|---|---|
| Proof system | Groth16 / BN254 (pairings) | **Hash-based STARK**, verified on-chain by our own Solidity contract |
| Trusted setup | Per-shape ceremony | **None** |
| Spend authorization | BabyJubJub EdDSA inside the circuit | **Hash only**: prove knowledge of the spending secret; no EC signature |
| Commitments, nullifiers, Merkle tree | Poseidon over BN254 | Hash chosen with the stack (Demo-0/1); digests ≥256 bits; no Poseidon2 |
| Note encryption | ECDH + AES-GCM | **Hybrid ML-KEM-1024** + classical ECDH, AES-256-GCM (`NOTE_ENCRYPTION_V2_SPEC.md`) |
| Shield key | Derived from an Ethereum signature over a fixed message | Fresh randomness + KEM (no signature-derived keys) |

**Deliberately classical:** Ethereum transaction signing (the user's wallet, the relayer), CCTP attestations, and the classical half of the hybrid KEM. These are listed openly in the demo write-up.

**Not in the demo:** audits, mainnet, MPC/SALT custody (D6), batching, and gas optimisation beyond fitting Ethereum's per-transaction limits.

## 2. The main technical risk: verifying a STARK on an EVM chain

| Constraint | Value | Consequence |
|---|---|---|
| STARK proof size | Typically 100–300 KB. A public post-quantum STARK private-transaction system reports ~290–300 KiB | Too big for one transaction |
| Transaction size in the public mempool | Geth's txpool rejects transactions over 128 KB | The proof must be **split across several transactions** (staged verification), or FRI parameters tuned for a smaller proof |
| Calldata pricing | EIP-7623 floor ≈ 40 gas per non-zero byte → 300 KB ≈ 12M gas | Testnet gas is free, but per-transaction limits still apply |
| Per-transaction gas cap | EIP-7825: 2^24 ≈ 16.7M | Each verification stage must fit |
| Contract bytecode size | EIP-170: 24,576 bytes | A STARK verifier is bigger than this, so it must be split into libraries or helper contracts |
| Blobs (EIP-4844) | KZG-committed and not readable by the EVM | **Not usable**: KZG isn't post-quantum and the verifier can't read blob data |

### What the stack must satisfy

1. **Hash-based only:** no elliptic curve or pairing anywhere in proving or verification.
2. **Zero-knowledge:** the proof must hide the witness. Many deployed STARKs (rollups) don't, because they don't need privacy. A stack without a hiding mode can't be used for a shielded pool.
3. **Full-width digests:** Merkle commitments of at least 256 bits. Existing EVM verifiers truncate to 160 bits to save gas, which leaves about 80 bits of collision resistance and less against a quantum attacker.
4. **Proven soundness bounds** for the chosen parameters, not conjectured ones.
5. **Fits Ethereum's limits:** 128 KB per transaction, 16.7M gas per transaction, 24 KB of contract bytecode (EIP-170).
6. **A license we can use.**

### Stack candidates (decided in Demo-0)

Desk research on 2026-12-05; nothing has been run yet.

| Option | What exists | For | Against |
|---|---|---|---|
| **1a. Plonky3 + WHIR** (KoalaBear field), starting from the `sol-spartan-whir` Solidity verifier (MIT) | A research Solidity verifier for WHIR openings (May 2026). Its README reports, per transaction: about **3.0M–5.6M gas and 48–55 KB of calldata** for 100-bit-class configurations, and **10.7M gas / 99 KB** for a "terminal verifier" of recursively verified Spartan-WHIR proofs. Prover: `whir-p3` (Rust, Plonky3; Apache-2.0 or MIT) | **The only candidate whose proof fits in a single transaction.** Hash-based. Parameters under the proven Johnson bound. Licenses fit | It verifies commitment openings and one recursion setup, **not a general proof of our statement**. Merkle digests are truncated; full-width cost is unmeasured. Bytecode is over EIP-170, so it must be split. **Zero-knowledge isn't mentioned** in either repo. Research-stage, unaudited |
| **1b. Plonky3 + FRI with `HidingFriPcs`** + **our own Solidity FRI verifier** | Plonky3 (MIT/Apache-2.0) ships a zero-knowledge variant of its FRI commitment scheme (`fri/src/hiding_pcs.rs`, with `merkle-tree/src/hiding_mmcs.rs`). A deadlock in that hiding code (issue #2363) was fixed on 2026-10-10 in PR #2368, so use a Plonky3 version after that date | **The only candidate with a documented zero-knowledge mode.** Production-grade prover framework. Same field and tooling as 1a | No Solidity verifier for Plonky3 FRI proofs was found, so we'd write it. Proof size and gas unknown; likely needs staged verification |
| **2. Stwo** (Circle STARKs over M31) + **our own Solidity port** of its verifier | StarkWare's production prover/verifier, Apache-2.0. The verifier is `no_std` with a Keccak256 Fiat-Shamir channel meant for Solidity. Development moved to `starkware-libs/proving` in mid-2026 | Production prover. License fits | **No Solidity verifier exists:** an independent project wrote in late 2026 that it knows of none in production. One company claims a pure-Solidity Circle STARK verifier at about 20M gas, which is over the per-transaction cap; its pages now return 404 and the source isn't public. Zero-knowledge support couldn't be confirmed. The port is the biggest work item |
| Rejected: **Stone/Cairo** + StarkWare's Solidity verifier (`starkex-contracts`, Apache-2.0, the SHARP verifier on mainnet) | Battle-tested; splits a proof into a main proof plus several Merkle and FRI transactions | Exists and has run on mainnet for years | **Fails requirement 1:** the Cairo bootloader identifies each program by a **Pedersen hash chain**, which is an elliptic-curve hash. **Fails requirement 3:** Merkle digests are masked to 160 bits (`COMMITMENT_MASK` in `MerkleVerifier.sol`) |
| Rejected: zkVM (SP1/RISC Zero) with a Groth16/PLONK wrapper | Common way to verify STARKs on EVM | — | The wrapper is pairing-based, **not PQ** |
| Rejected: proof checked off-chain by the relayer | — | Cheap | Trusted verifier. Doesn't demonstrate anything |

**No candidate meets all six requirements today.** Demo-0 has to close the gap, and the lean is Plonky3 as the prover framework in either case:
- **First try 1a:** check whether WHIR can be made zero-knowledge in `whir-p3` and whether a verifier for our statement can be built on the existing Solidity code. If so, one transaction per proof removes the staged-verification machinery.
- **Otherwise 1b:** zero-knowledge is already there; the cost is writing the Solidity FRI verifier and probably staging verification across transactions.
- **Option 2** only if both fail.

### Where the Merkle tree is updated

Shields have no proof, but the on-chain tree has to use the same hash as the proof. Options, decided in Demo-1:
- **(a)** Hash in Solidity. Cheap if it's SHA-256 (precompile) or Keccak; expensive for Poseidon over a small field.
- **(b)** Shields queue leaves, and the next proof folds the queue into the root. The contract then only stores roots and nullifiers.

## 3. Milestones

| # | Milestone | Scope | Calendar | Agent-days |
|---|---|---|---|---|
| **Demo-0** | Stack spike | Toy statement (Merkle membership + nullifier) proven with Plonky3 (option 1a, then 1b; option 2 only if both fail). **Verified on Sepolia by our contract**, split across transactions if needed. Check each candidate against the six requirements in §2. **Benchmarks:** set up the harness; measure the Groth16 baseline; first toy-statement numbers. | 2–3 wks | 8–15 |
| **Demo-1** | PQ pool spec | Note, nullifier, tree format; hash; public inputs; key hierarchy (hash-only spending secret, ML-KEM-1024 keys, outgoing viewing key); tree-update strategy; staged-verification protocol if needed. Reuses `NOTE_ENCRYPTION_V2_SPEC.md` for encryption. Confirm the benchmark targets. | 1–2 wks | 4–8 |
| **Demo-2** | Transact program + prover | Membership, nullifiers, value conservation with range checks, distinct inputs, hash-only spend authorization, outputs; binds the transaction's `boundParams` hash. Native prover first, then WASM. **Benchmarks:** proving time, memory and proof size per shape and device. | 3–5 wks | 15–25 |
| **Demo-3** | Solidity verifier + PQ pool contracts | Verifier, staged-verification flow if needed, pool contracts in their own directory with PQ types, nullifier set, roots. **Benchmarks:** verification gas, transactions per proof, bytecode size. | 3–6 wks (parallel with Demo-2) | 15–30 |
| **Demo-4** | SDK | PQ keys from the mnemonic, hybrid ML-KEM-1024 envelope, scanning, prover integration (local only, never a remote prover). **Benchmarks:** scanning speed. | 3–4 wks (parallel) | 10–15 |
| **Demo-5** | Relayer, frontend, testnet deploy | Relayer submits the verification; frontend flows; deploy; scripted demo with recorded transaction hashes. **Benchmarks:** full matrix and the final report against the targets, with a go / no-go recommendation. | 2–3 wks | 6–12 |
| Stretch | CCTP shield-in to the PQ hub | Same cross-chain flow as today's demo | +1–2 wks | +4–8 |

**Total:** about 2.5–4 months calendar, ≈60–100 agent-days. Demo-0 is the gate: if neither stack verifies on-chain within Ethereum's limits, stop and re-plan before Demo-2/3.

## 4. Verification (demo level: no audits, but no shortcuts in what's claimed)

- **Demo-0:**
  - a valid toy proof verifies on Sepolia;
  - flipping a bit, truncating, or changing a public input makes it fail;
  - gas and transaction count are recorded;
  - a written check of the chosen stack against the six requirements in §2, including **zero-knowledge** and **full-width digests**.
- **Demo-2:** a negative-witness suite, where each case must fail to prove or fail to verify:
  - wrong Merkle path or root;
  - wrong nullifier;
  - value imbalance;
  - out-of-range value;
  - duplicate input;
  - wrong spending secret;
  - changed `boundParams` hash.

  Semantics match the classical circuit on the golden-vector scenarios.
- **Demo-3:**
  - the Solidity verifier agrees with the native verifier on ≥1,000 valid and invalid proofs;
  - forge tests for the pool flows use **real proofs, with no bypass or testing mode**;
  - every verification stage fits under the 16.7M gas cap and the 128 KB size limit.
- **Demo-4:**
  - ML-KEM-1024 passes NIST ACVP known-answer tests;
  - envelope test vectors round-trip;
  - tampering tests are rejected;
  - mnemonic-to-key vectors are stable.
- **Demo-5:**
  - an end-to-end run on testnet (shield → transfer → unshield) with recorded transaction hashes;
  - a **PQ inventory check**: a written list showing that no elliptic-curve or pairing primitive sits on the privacy path except the classical half of the hybrid KEM and Ethereum transaction signing.
- **Benchmarks, at every milestone:** numbers recorded in `BENCHMARKS.md` §5 following the method in its §4 (committed scripts, median of 5 runs, real proofs, zero-knowledge on, second-machine re-run within ±20%).

## 5. Open items

- Demo chain: Sepolia (same as the current demo) or an L2 testnet with looser transaction limits.
- Benchmark targets in `BENCHMARKS.md` §6 are proposals; confirm before Demo-2.
- Whether the demo reuses the current relayer and frontend or gets a minimal dedicated UI.
