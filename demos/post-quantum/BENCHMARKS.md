# Post-Quantum Armada: Benchmarks

*Living document. Last updated 2026-12-06. No post-quantum numbers have been measured yet. Results go in §5 as milestones complete.*

---

## 1. Purpose

Show how the post-quantum pool performs against today's Groth16 pool, and decide whether it's usable (`PLAN.md` §5, phase 2). The numbers also drive decision D5: verify each transaction directly, batch, or move the hub to cheaper gas.

## 2. What we measure

| Area | Metric | Unit |
|---|---|---|
| Proving | Time to generate one proof | seconds (median of 5) |
| Proving | Peak memory | MB |
| Proving | Prover download size (WASM + data) | MB |
| Proof | Proof size | bytes |
| Proof | Calldata per transfer (proof + public inputs + ciphertexts) | bytes |
| Verification | Transactions needed to verify one proof | count |
| Verification | Gas per stage and in total | gas |
| Verification | Verifier bytecode size | bytes per contract |
| Whole transfer | Total gas for shield, transfer, unshield | gas |
| Whole transfer | Cost per transfer at reference gas prices (1, 5, 20 gwei; ETH price stated) | USD |
| Whole transfer | Cost per transfer when N transfers share one proof (N = 10, 100), if batching is built | USD |
| Security | Soundness of the chosen parameters, proven bound | bits |
| Security | Zero-knowledge on; Merkle digest width | yes/no; bits |
| Wallet | Note scanning speed (ML-KEM-1024 decapsulation + decrypt) | notes per second |

## 3. Matrix

| Dimension | Values |
|---|---|
| Shapes (inputs × outputs) | 1×2, 2×2, 2×3, 8×4 (smallest common, typical, relayed with fee, largest) |
| Devices | Desktop native; desktop browser (WASM); iPhone (Safari); mid-range Android (Chrome) |
| Stack variants | Each candidate still alive after Demo-0 |
| Hash variants | Each candidate hash (e.g. Poseidon over the small field vs Keccak) |
| Security levels | The demo level, and one higher level to show the cost of more margin |

## 4. Method

- Benchmark scripts are committed next to the code, and each result row names the commit.
- Hardware, OS, browser and versions are recorded with every run.
- Report the median of 5 runs, with min and max.
- A second machine re-runs the desktop numbers; they must agree within ±20%.
- Gas is measured with **real proofs** on a local fork and confirmed on Sepolia. No testing mode or proof bypass.
- Proofs are generated with zero-knowledge on and full-width digests. A result with either turned off is labelled and doesn't count toward the targets.
- The Groth16 baseline is measured the same way, on the same devices.

## 5. Results

### Baseline: today's pool (Groth16 over BN254)

| Metric | 1×1 | 1×2 | 2×2 | 1×3 | 8×4 | Source |
|---|---|---|---|---|---|---|
| Circuit size | ~20k–94k constraints across shapes | | | | | launch review, 2026-09 |
| Proof size | 256 B | 256 B | 256 B | 256 B | 256 B | Groth16 constant |
| Transfer gas, **without** proof verification | 736,974 | 760,210 | 779,070 | 835,298 | 1,113,065 | golden vectors (captured with proofs bypassed) |
| Proof verification gas | est. 200k–260k | | | | | estimate; to measure with real proofs |
| Transactions per transfer | 1 | 1 | 1 | 1 | 1 | |
| Proving time, desktop / browser / phone | to measure | | | | | |
| Peak proving memory | to measure | | | | | |

### Post-quantum pool

| Milestone | Stack | Statement | Device | Prove time | Memory | Proof size | Txs | Verify gas | Soundness | ZK | Commit | Date |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Demo-0 | — | toy (membership + nullifier) | — | — | — | — | — | — | — | — | — | — |
| Demo-2 | — | transfer 1×2 | — | — | — | — | — | — | — | — | — | — |
| Demo-3 | — | transfer 1×2, on-chain | — | — | — | — | — | — | — | — | — | — |
| Demo-5 | — | all shapes, all devices | — | — | — | — | — | — | — | — | — | — |

### Published figures for reference (not ours, not comparable like for like)

| System | What it is | Reported |
|---|---|---|
| `sol-spartan-whir` (research, May 2026) | Solidity verifier for WHIR commitment openings over KoalaBear, not a full proof | about 3.0M–5.6M gas and 48–55 KB per transaction; 10.7M gas / 99 KB for a recursion verifier |
| TzEL (Tezos rollup, not EVM) | Post-quantum private transactions with recursive STARKs | proofs ~290–300 KiB; verify ~33 ms; prove 4.9–7.7 s on a 64-core server |
| EIP-8288 (draft) | Estimates for hash-based proofs on Ethereum | STARKs over 128 KB; "many millions of gas" |

## 6. Proposed targets (to confirm before Demo-2)

| Target | Proposed value | Why |
|---|---|---|
| Proof + calldata per transaction | ≤ 128 KB | Geth rejects larger transactions |
| Gas per verification transaction | ≤ 16.7M | EIP-7825 cap |
| Transactions per transfer | 1 preferred; at most 4 | UX and relayer complexity |
| Total verification gas, 1×2 | ≤ 10M direct; report the batched figure too | Roughly 10× today's transfer; anything above needs batching (D5) |
| Proving time, 1×2 | ≤ 10 s desktop native; ≤ 30 s desktop browser; ≤ 90 s mid-range phone | Usable without handing proving to a server |
| Peak proving memory | ≤ 2 GB in the browser | Phone browsers kill larger tabs |
| Soundness | ≥ 100 bits, proven bound, for the demo; production level set in D3 | Matches the best published EVM verifier figures |
| Zero-knowledge and full-width digests | On | Hard requirements |

**Cost example:** at 1 gwei and $3,000 per ETH, 1M gas costs $3. Today's transfer (about 1.1M gas) is roughly $3; a 10M-gas direct verification would be roughly $30. That gap is why batching and the choice of hub chain are open (D5).
