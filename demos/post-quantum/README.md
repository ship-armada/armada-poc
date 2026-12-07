# Post-Quantum Armada

Work toward a post-quantum (PQ) version of the Armada shielded pool.

**Status (2026-12-07):** direction decided; demo work not started. Everything here is a draft for review, and these documents are updated as the work proceeds (`PLAN.md` §9 is the progress log).

> **Why now:** on 2026-12-06 the Ethereum Foundation [advised](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that BN254 should be treated as insecure even against classical attackers. Today's shielded pool proves with Groth16 over BN254, so it won't go to mainnet as is. The post-quantum pool has no BN254 anywhere.

## Direction

- Build the post-quantum pool as Armada's shielded pool.
- First: a testnet demo with the same flows as today's Sepolia demo, **benchmarked against today's pool**.
- Not pursued: launching the BN254 pool, or porting it to BLS12-381.

## Documents

| File | What it is |
|---|---|
| [`PLAN.md`](PLAN.md) | **Start here.** Direction, what replaces what, decisions, execution phases, risks, verification plan, progress log |
| [`DEMO_PLAN.md`](DEMO_PLAN.md) | Testnet demo: the on-chain STARK verification problem, stack requirements and candidates, milestones Demo-0 to Demo-5 |
| [`BENCHMARKS.md`](BENCHMARKS.md) | What we measure, how, the Groth16 baseline, proposed targets, results |
| [`NOTE_ENCRYPTION_V2_SPEC.md`](NOTE_ENCRYPTION_V2_SPEC.md) | Hybrid ML-KEM-1024 note encryption, plus what a quantum attacker gets from today's scheme |
| [`BACKGROUND.md`](BACKGROUND.md) | General background research on post-quantum shielded pools (October 2026) |

## What changes, in one table

| Today | Post-quantum replacement |
|---|---|
| Groth16 / BN254 proofs and on-chain pairing verifier | Hash-based STARK with a Solidity verifier; no trusted setup |
| BabyJubJub EdDSA spend authorization | Hash-only proof of the spending secret |
| Curve25519 ECDH note encryption; shield key derived from an Ethereum signature | Hybrid ML-KEM-1024 + ECDH; no signature-derived keys |
| Poseidon over BN254 for commitments, nullifiers, tree | Still hash-based; the hash moves with the proof system (no Poseidon2) |
| Ethereum transaction signing, CCTP attestations | Out of scope (follow Ethereum and Circle) |

## Picking up work

Open work is in GitHub issues labelled **`post-quantum`**, plus **`pq-demo`** for demo milestones. Start with the tracking issue. Each issue links the relevant section here and lists its completion criteria. When you finish something, add a line to the progress log and the evidence log in `PLAN.md`.
