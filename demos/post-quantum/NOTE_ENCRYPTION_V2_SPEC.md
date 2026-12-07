# Note Encryption v2: Hybrid Post-Quantum Envelope (spec A1, DRAFT 0.1)

*2026-12-04, note added 2026-12-06. Not reviewed. Byte layouts are proposals for review. Used by the PQ pool (`DEMO_PLAN.md`).*

> **Reading this after 2026-12-06:** the spec was written against the classical pool's types, when that pool was still going to launch. The key derivation (§5), key schedule (§6), shield scheme (§8), addresses (§9) and requirements R1–R5 and R7 carry over to the PQ pool unchanged. The layouts in §7, requirement R6 and the gas estimate in §12 describe the classical pool; the PQ pool gets dedicated fields, defined in its own spec (Demo-1).

---

## 1. Scope

**In scope:** how note data is encrypted for:
- transfer outputs (`CommitmentCiphertext`): receiver copy, sender copy, memo, annotation data;
- shields (`ShieldCiphertext`), including CCTP shield-in and gasless shields;
- the key material those need (ML-KEM keys, outgoing viewing key) and how it's derived from the mnemonic.

**Out of scope:** circuits, spend authorization, commitments, nullifiers, the Merkle tree, and the key-directory contract (D7).

**Goal:** a v2 ciphertext posted on-chain can't be decrypted by an adversary who can break elliptic curves (Shor), and is still at least as hard to decrypt as today if ML-KEM turns out to be broken.

**For the PQ demo pool:** the envelope is used unchanged. The demo pool defines its own spending key and MPK, with hash-only spend authorization (Demo-1 spec). So requirement R6 below applies only to the classical pool.

## 2. What v1 does today

Read from the SDK, `@railgun-community/engine` 9.5.1, `dist/`.

| Item | v1 mechanism | Source |
|---|---|---|
| Viewing key | Ed25519 key pair. The private key is a 32-byte **seed**; the scalar is `clamp(SHA-512(seed))`. The public key is part of the 0zk address. | `utils/keys-utils.js` |
| Nullifying key | `nk = Poseidon(viewing seed)`; `MPK = Poseidon(spendPubX, spendPubY, nk)` | `wallet/abstract-wallet.js` |
| Transfer shared key | Blinded ECDH: `blindedSenderViewingKey` / `blindedReceiverViewingKey` are the viewing public keys multiplied by a per-note blinding scalar. Shared key = `SHA-256(scalar · blinded key)`. Both parties can compute it. | `utils/keys-utils.js` |
| Note body | AES-256-GCM (16-byte IV) over `[encoded MPK, token hash, random‖value, memo]`. Three blocks plus IV and tag go in `ciphertext[4]`; the encrypted memo goes in `memo`. | `note/transact-note.js` |
| Annotation data | AES-256-CTR **keyed directly by the sender's viewing seed**, over `outputType, senderRandom, walletSource` | `note/memo.js` |
| Shield | `shieldPrivateKey` is derived from the shielder's **Ethereum signature over the fixed message `'RAILGUN_SHIELD'`**. Shared key = ECDH(shieldPrivateKey, receiver viewing public key). `encryptedBundle` = AES-GCM(random) + **AES-CTR(receiver viewing public key) keyed by `shieldPrivateKey`**. `shieldKey` = Ed25519 public key of `shieldPrivateKey`. | `note/shield-note.js` |

## 3. What a quantum attacker gets from v1

1. **Every note received by a known address.** The address contains the viewing public key. Shor turns it into the viewing scalar, which is all the ECDH needs. The attacker can trial-decrypt every note and read value, token, note randomness, memo, and the sender's MPK when the sender chose to reveal it.
2. **Unknown addresses, through shields.** An Ethereum account that has sent a transaction has a public secp256k1 key. Shor recovers the shielder's private key. Ordinary wallets sign deterministically (RFC 6979), so the attacker can re-create the `'RAILGUN_SHIELD'` signature and with it `shieldPrivateKey`. That decrypts the receiver's viewing public key, and route 1 takes it from there. **Every wallet is funded through shields, so this reaches essentially every wallet.**
3. **Not exposed by Shor alone:**
   - the nullifying key and annotation data, because both are keyed by the viewing *seed* and Shor only gives the scalar (SHA-512 is in between). The attacker learns what a wallet received, not directly when it spent;
   - spending keys, because the spending public key never appears on-chain.

## 4. Requirements

- **R1:** every key that protects on-chain data comes from (a) a fresh ML-KEM shared secret, (b) a secret derived by hashing from the mnemonic, or (c) both. Nothing may be recoverable from a public EC key or an Ethereum signature.
- **R2 (hybrid):** the note key mixes the classical secret and the ML-KEM secret, so breaking one isn't enough.
- **R3:** each derived key encrypts exactly one message, so nonces are never reused.
- **R4 (uniform size):** every output has the same envelope size, including change, fee and self-addressed notes.
- **R5:** versioned. A v2-capable recipient never gets a v1-only note, and unknown versions are skipped rather than crashing the scan.
- **R6 (classical pool only):** the existing MPK and spending keys stay the same. Upgrading a wallet to v2 doesn't change its MPK.
- **R7:** the sender can still decrypt their own outputs.

## 5. Keys and derivation

Per wallet index, derived only by hashing:

```
pq_root     = hardened HMAC-SHA512 derivation from the BIP39 seed under a NEW purpose path   (O1)
mlkem_seed  = HKDF-SHA-256(pq_root, info = "armada/v2/mlkem-seed")   → 64 bytes (d ‖ z)
ovk         = HKDF-SHA-256(pq_root, info = "armada/v2/ovk")          → 32 bytes
(ek, dk)    = ML-KEM-1024.KeyGen_internal(d, z)                     # FIPS 203 deterministic key generation from a seed
```

- Store the seed, not `dk`.
- **Viewing-key export** becomes the bundle `{viewing seed, mlkem_seed, ovk}`.

## 6. Hybrid key schedule

Notation: `‖` means concatenation; `chainId` is 8 bytes big-endian (hub chain); `kem_id` is 1 byte (`0x02` = ML-KEM-1024, per decision D2; `0x01` is reserved for ML-KEM-768).

**Transfer output:**

```
ss_c            = v1 shared key (blinded ECDH)                                 # classical part
(ct_pq, ss_pq)  = ML-KEM-1024.Encaps(ek_receiver)                              # PQ part
K_note          = SHA3-256("armada/note/v2" ‖ kem_id ‖ chainId ‖ ss_pq ‖ ss_c ‖
                           blindedSenderViewingKey ‖ blindedReceiverViewingKey ‖ ct_pq)
```

**Sender copy (R7):**

```
K_wrap      = HKDF-SHA-256(ikm = ovk, salt = SHA-256(ct_pq), info = "armada/v2/sender-wrap")
sender_wrap = AES-256-GCM(K_wrap, nonce = 0^12, plaintext = ss_pq)              # 48 bytes
```

`K_wrap` is unique per note because `ct_pq` is (R3).

**Annotation data** is keyed by `K_annot = HKDF-SHA-256(ikm = ovk, salt = SHA-256(ct_pq), info = "armada/v2/annotation")` and encrypted with an AEAD.

**Combiner rationale.** Same structure as X-Wing (SHA3-256 over both secrets plus the classical transcript), and it also includes `ct_pq`. X-Wing can't be used off the shelf: it's defined only for ML-KEM-768 + plain X25519, and our classical part is blinded ECDH. **The combiner needs explicit sign-off in the A1 crypto review.**

## 7. Transfer output layout (existing `CommitmentCiphertext`, no contract change)

| Field | v1 | v2 |
|---|---|---|
| `ciphertext` (bytes32[4]) | AES-GCM under `ss_c` | **same layout** under `K_note` |
| `blindedSenderViewingKey` / `blindedReceiverViewingKey` | blinded keys | unchanged |
| `memo` | encrypted memo block | encrypted memo under `K_note` |
| `annotationData` | AES-CTR annotation (~48–64 B) | **v2 envelope** |

```
annotationData (v2) =
  0xA2            magic/version (1 B); v2 is also told apart from v1 by length
  kem_id          1 B
  ct_pq           1568 B (ML-KEM-1024)
  sender_wrap     48 B
  annotation_aead IV 12 ‖ ciphertext ‖ tag 16   (outputType, senderRandom, walletSource)
```

## 8. Shield layout (needs the A2 type change: approved)

```
e               = fresh random Ed25519 seed per shield (NOT derived from any Ethereum signature)
shieldKey       = Ed25519 public key of e                                      # existing 32-byte field
ss_c            = SHA-256(scalar(e) · vpk_receiver)
(ct_pq, ss_pq)  = ML-KEM-1024.Encaps(ek_receiver)
K_shield        = SHA3-256("armada/shield/v2" ‖ kem_id ‖ chainId ‖ ss_pq ‖ ss_c ‖ shieldKey ‖ ct_pq)
encryptedBundle = AES-GCM(random) under K_shield
```

- **Drop v1's `encryptedReceiver`**: it's the link used in route 2 of §3. A shielder who wants a record keeps it locally.
- **Self-shields still encapsulate** (R4).
- `ShieldCiphertext` gains a variable `bytes` field for `kem_id ‖ ct_pq`. The exact struct is in the A2 contract spec.

## 9. Addresses and key distribution (D7)

`ek` is 1,568 bytes. **Proposed:** address v2 = bech32m(`MPK ‖ vpk ‖ SHA-256(ek)`). Senders fetch `ek` from a key directory, such as an on-chain event registry (≈60k gas once per wallet) served by the indexer, or get it in a payment request, then check it against the fingerprint.

**Linkability:** publishing `ek` from an Ethereum account links that account to the 0zk address, so publish through the relayer or a fresh account.

## 10. Scanning

One ECDH (as today) plus one ML-KEM-1024 decapsulation per note. No view tag in v2.0: measure first (O4).

## 11. Versions and transition

- A sender **must** produce v2 for an address that carries an `ek` fingerprint.
- A receiver accepts v1 and v2 and skips unknown versions.
- **Mainnet launches v2-only**, so there's no v1 anonymity set to split.

## 12. D2 gas estimate (Ethereum L1 hub): decided ML-KEM-1024

Estimates, to be confirmed by a gas test (±10%).

| Per output | ML-KEM-768 | ML-KEM-1024 |
|---|---|---|
| Added bytes (padded) | 1,152 B | 1,632 B |
| Calldata (~16 gas/byte) | ~18.4k | ~26.1k |
| Event data, if re-emitted (8 gas/byte) | ~9.2k | ~13.1k |
| Memory and hashing | ~1k | ~1k |
| **Total per output** | **~29k** | **~40k** |

- **Typical relayed 1-in, 3-out transfer** (golden vector `transact-1x3`: 835k gas with proofs bypassed, plus an estimated ~250k for Groth16 verification ≈ 1.09M):
  - ML-KEM-768 adds ~87k gas (≈ +8%);
  - ML-KEM-1024 adds ~120k gas (≈ +11%);
  - the difference between them is ~33k gas, about 3%.
- **EIP-7623 calldata floor:** doesn't apply, because execution gas dominates.

## 13. Open items

| # | Item | Where it's resolved |
|---|---|---|
| O1 | `pq_root` derivation path | SDK work |
| O2 | Key directory and how publishing avoids linking accounts | D7 |
| O3 | Keep blinded ECDH as the classical part, or switch to plain ephemeral X25519 + `ovk` (simpler, closer to X-Wing) | A1 review |
| O4 | Scanning speed; whether a view tag is needed | SDK work |
| O5 | `ShieldCiphertext` struct shape (approved in principle) | A2 contract spec |
| O6 | Relayer/indexer size limits; whether the ciphertext is re-emitted in events | A2/A5 |
| O7 | v1 uses a **16-byte GCM IV**. The second implementation must support it (Go `cipher.NewGCMWithNonceSize` does), or v2 moves to a 12-byte IV | A1 vectors |
| O8 | ML-KEM library for TS (browser + Node) and for the second implementation (`@noble/post-quantum`, Go `crypto/mlkem`, RustCrypto `ml-kem`, liboqs): check audit status and ACVP coverage | SDK work |

## 14. Verification

See `PLAN.md` §8 (encryption spec row) and `DEMO_PLAN.md` §4 (Demo-4).
