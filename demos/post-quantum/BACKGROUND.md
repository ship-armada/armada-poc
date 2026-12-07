# What Would a Post-Quantum Shielded Pool Look Like?

*Research notes on designing private on-chain pools that survive quantum computers.*

---

## Why this matters now

Shielded pools — Zcash, Tornado Cash, Railgun, Privacy Pools and their descendants — all share the same architecture: users deposit into a contract, and later withdraw by proving in zero knowledge that they own an unspent note, without revealing which one. The privacy comes from a handful of cryptographic primitives: zk-SNARKs, elliptic-curve commitments and key agreement, and curve-based signatures.

A cryptographically relevant quantum computer running Shor's algorithm breaks every one of those elliptic-curve primitives. But the more urgent problem is not future forgery — it is **harvest now, decrypt later (HNDL)**. A blockchain is a public, append-only archive. Every encrypted note, memo, and stealth-address announcement ever posted on-chain is *already harvested by default*. When the curves break, an adversary can retroactively recover shared secrets, decrypt note values and memos, and link addresses across the entire history of the pool. Privacy breaches are irreversible — no protocol upgrade can re-encrypt a leaked ciphertext.

The durability question is simple: a shielded pool is post-quantum only when **the whole privacy path is** — proof system, commitments, nullifiers, note encryption, and spend authorization. Let us walk through each component.

## What breaks, component by component

| Component | Today's choice | Quantum status |
|---|---|---|
| Proof system | Groth16 / PLONK-KZG / Halo2 / Bulletproofs | Broken (pairings & discrete log fall to Shor) |
| Commitments / nullifiers | Pedersen commitments on curves | Broken hiding (Shor); hash-based ones fine |
| Note encryption (memos, amounts) | ECDH key agreement + AEAD | Broken (HNDL-exposed today) |
| Spend authorization | Schnorr / ECDSA signatures | Broken |
| Stealth addresses | Curve-based (e.g. secp256k1 DKSAP) | Broken |
| Merkle trees / hashing | SHA-256, Poseidon | Weakened only quadratically (Grover) — fix with bigger outputs |

The good news: hash functions are the foundation of everything that survives. Grover's algorithm gives only a quadratic speedup, which 256-bit+ outputs comfortably absorb.

## The post-quantum stack

### 1. Proof system: hash-based ZK (STARKs / FRI)

The natural replacement for pairing-based SNARKs is **zk-STARKs**: transparent (no trusted setup), and secure under collision resistance of hash functions. The trade-offs are real:

- Proofs are tens to hundreds of kilobytes instead of ~200 bytes. On Ethereum today, verifying a STARK proof costs roughly **20× the gas** of a SNARK — too expensive for direct on-chain verification per withdrawal.
- The practical pattern is **recursion and aggregation**: batch many pool operations off-chain, prove them with STARKs, and post one aggregated proof. This is exactly the direction of Ethereum's own post-quantum roadmap (lean consensus, EIP-8141-style validation frames for off-chain proof aggregation).
- Alternatives exist — lattice-based SNARKs, MPC-in-the-head systems (Ligero, Picnic) — with different proof-size/verifier-cost trade-offs, but hash-based systems are the most conservative and best understood.

### 2. Commitments, notes and nullifiers: hash everything

This is the easiest part. A note commitment `H(value, owner, randomness)` and a nullifier `H(secret, note_id)` built from a collision-resistant hash are already post-quantum. The design question is *which* hash:

- **ZK-friendly hashes** (Poseidon2, Rescue-Prime) are hundreds of times cheaper inside circuits than SHA-256, but are younger and less battle-tested — note that Ethereum's 2026 PQ roadmap has drifted back toward SHA/BLAKE as binary-field proof systems made exotic hashes less necessary.
- A conservative pool might use SHA-256/BLAKE3 outside circuits and a ZK-friendly hash inside, or standardize on one hash everywhere for simplicity.

Either way, commitments are proofs-of-knowledge-of-preimage: quantum adversaries gain nothing beyond Grover.

### 3. Note encryption: ML-KEM instead of ECDH

This is where HNDL bites hardest. Replace Diffie–Hellman note encryption with **ML-KEM (Kyber, FIPS 203)** — possibly hybrid X25519 + ML-KEM-768 so an attacker must break both. Every encrypted memo posted today under hybrid KEM stays safe even after curves fall. This is what real deployments are already doing (see below).

### 4. Spend authorization: PQ signatures, or no signatures at all

Two approaches:

- **NIST PQ signatures**: ML-DSA (Dilithium), FN-DSA (Falcon), or SLH-DSA (SPHINCS+). Sizes are the pain: ~2.4 KB signatures for ML-DSA-44, ~17 KB for SLH-DSA-128f, versus 64 bytes for EdDSA. Falcon is compact (~690 B) but trickier to implement. All are cheap to *verify* classically — but verifying them *inside a ZK circuit* requires millions of constraints (NTTs, non-native modular arithmetic).
- **Signature-free authorization**: prove knowledge of the note secret directly in the proof itself — the proof *is* the authorization. Since a hash-preimage proof is post-quantum, you can skip signatures entirely for spends. This is arguably the cleanest design for a pool: the ZK-ACE line of work shows hash-only authorization circuits can be ~500–2000× smaller than embedding PQ signature verification. The ZKPoSP paper similarly shows you can keep legacy addresses while replacing signing with a NIZK proof of seed knowledge.

### 5. Stealth addresses and key hierarchy

Receiving privately requires the sender to derive a one-time address for the recipient. Curve-based stealth protocols must be replaced with KEM-based constructions (ephemeral ML-KEM encapsulation to a recipient's public key, deriving the note key from the shared secret). Scalability of PQ stealth addresses — calldata bloat and scanning costs — is an active research problem.

## A reference design

Putting it together, a PQ shielded pool (on an EVM chain, say) looks like:

1. **Deposit**: user commits `H(amount, pubkey_hash, randomness)` into a Merkle tree; posts an ML-KEM-encrypted note for themselves/the recipient.
2. **Withdrawal/transfer**: user generates a STARK proving: (a) knowledge of a leaf in a recent Merkle root, (b) correct nullifier derivation `H(secret, leaf_index)`, (c) balance conservation. No signatures — the proof is the spend authority.
3. **On-chain**: nullifier set + Merkle root updates, with proofs verified via an aggregation layer (batch STARK verification or a rollup-style operator) to keep gas sane.
4. **Wallets**: hash-derived key hierarchy; viewing keys are just hash keys — trivially PQ.

Notably, nothing here needs a trusted setup, and the *entire* security story reduces to hash functions plus one lattice KEM.

## Who is actually building this

This is no longer purely theoretical:

- **Neptune Cash / Neptune Privacy** — a PoW L1 built on zk-STARKs and mutator sets, PQ from genesis.
- **TzEL (Tezos Encrypted Ledger)** — an experimental Tezos rollup that "replaces elliptic-curve cryptography with hashes, ML-KEM, and STARK proofs", live on testnet.
- **Protocol 01 (Solana)** — a PQ privacy layer combining STARKs, hybrid X25519 + ML-KEM-768 stealth addresses, Winternitz one-time signatures, and an on-chain FRI verifier.
- **Ethereum's lean roadmap** — hash-based signatures aggregated via STARKs, and explicit requirements that new confidentiality protocols adopt ML-KEM to stop accruing "privacy troves".

## What is still needed

1. **Cheap verification of hash-based proofs on-chain.** Either gas repricing/precompiles for STARK verification, or mature aggregation layers. This is the single biggest blocker for EVM deployment.
2. **Standardized, audited PQ components for privacy apps**: ML-KEM note-encryption formats, KEM-based stealth address schemes, hash-derivation standards for pool keys.
3. **A decision on hashes**: ZK-friendly hashes need more cryptanalysis mileage, or proof systems need to keep getting better at SHA/BLAKE.
4. **Wallet and UX work**: larger keys/signatures, proof delegation without leaking witnesses (delegating proving leaks your secrets unless the proof is ZK end-to-end), and PQ-aware light clients.
5. **Compliance features that are also PQ**: association-set / viewing-key disclosures (Privacy Pools-style) must be rebuilt on hash-based primitives — doable, but needs design work.
6. **Migration discipline**: hybrid schemes (classical + PQ) during transition, and an acceptance that any pool *not* using PQ note encryption today is writing tomorrow's data breach.

## Bottom line

A post-quantum shielded pool is architecturally simpler than today's pools in one respect — everything reduces to hashes and one KEM, no trusted setup, no pairings — and harder in another: proof sizes and on-chain verification costs. The cryptography is ready enough that testnets exist today. The gating item is economics: making hash-based proofs cheap enough to verify where users actually transact. Given that encrypted chain data is being harvested *right now*, the privacy side of the PQ transition cannot wait for the signature side.

---

*Sources: NIST FIPS 203/204/205; Ben-Sasson et al. (STARKs, 2018); "SoK: Stablecoins in the Quantum Era" (arXiv 2026); "Post-Quantum Threats to Ethereum Privacy" (ethresear.ch, 2026); ZKPoSP (ePrint 2026/1508); ZK-ACE (arXiv 2603.07974); TzEL, Neptune, Protocol 01 project documentation.*
