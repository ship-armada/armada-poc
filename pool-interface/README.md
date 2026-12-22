# @armada/pool-interface

The published external interface of the Armada launch privacy pool (#680, roadmap K-0). The SDK, relayer, app,
selective-disclosure checker and the Nitro adjudicator build against this package. The pool contracts are brought to
it by K-4 (fee notes), K-7 (owned path), K-8 (keys in contract code) and K-9 (BLS12-381).

**Status: draft (`0.1.0-draft.2`).** The current `PrivacyPool` does **not** implement this interface yet. Items still
open with the Nitro lane are marked **P-1 open** (#679); until answered they follow AFDudley's reference pool
(PoolSol). Every change is announced on #680 and recorded in the changelog below.

## Contents

| Path | What |
|---|---|
| `contracts/privacy-pool/api/` (repo) | Source of truth: `ArmadaPoolTypes.sol`, `IArmadaPool.sol`, `IArmadaGaslessShield.sol` |
| `abi/*.json` | JSON ABIs (generated) |
| `src/generated/*.abi.ts` | The ABIs `as const`, plus human-readable fragments for ethers v6 (generated) |
| `src/generated/*.selectors.ts` | Function selectors and event topics, keyed by signature (generated) |
| `src/generated/types.ts` | TypeScript struct types (generated; integers are `bigint`, addresses and bytes hex strings, fixed-size arrays tuples) |
| `src/generated/index.ts` | Re-exports every generated module (generated) |
| `src/enums.ts` | `TokenType`, `UnshieldType` as `bigint` constants, matching how ethers v6 decodes `uint8` (hand-written: ABIs carry no enum member names) |

Regenerate after any change to the Solidity interfaces: `npx hardhat compile && npx ts-node scripts/pool-interface/generate.ts`.
`abi/` and `src/generated/` belong to the generator: it removes files it no longer produces. `test/pool_interface.ts`
fails in CI if this package is stale (including leftover files); `test-foundry/ArmadaPoolInterface.t.sol` pins the
selectors on the Solidity side, against the current pool's where it has the function.

## The pool at launch

- Single chain (Ethereum mainnet), Groth16 over BLS12-381. No CCTP, yield, fee module, pause, emergency pause or
  withdraw-only mode: nothing can stop shields, transfers or unshields.
- Owner: the armada-2 governance timelock. Owner actions: `setShieldFee` (≤ 10%), `addToBlocklist` /
  `removeFromBlocklist` (USDC can't be blocked), two-step ownership transfer. Treasury and fee-note owner are
  immutable. Verification keys are fixed at deploy (no setter).

## Rules

### Curve and field

- BLS12-381. `SNARK_SCALAR_FIELD` = r =
  `52435875175126190479447740508185965837690552500527637822603658699938581184513`.
- Points use the EIP-2537 layout: a G1 coordinate is `[hi, lo]`, a G2 coordinate is `[c0.hi, c0.lo, c1.hi, c1.lo]`.
  Verifying keys store G2 elements negated (`beta2Neg`, `gamma2Neg`, `delta2Neg`).
- Commitment = `Poseidon(npk, tokenID, value)` over the BLS12-381 field; for ERC20, `tokenID` is the token address,
  zero-extended. `npk < r`.

### Proof public inputs

| Path | Inputs | Key set |
|---|---|---|
| `transact` | `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M]]` | plain (19 shapes) |
| `transactOwned` | `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M], ownerField]` (N+M+3) | owned (**P-1 open**: layout; 32 shapes, 1–8 × 1–4) |

`boundParamsHash = uint256(keccak256(abi.encode(BoundParamsCore))) % r`, over the **first seven** `BoundParams`
fields only (`IArmadaPoolTypes.BoundParamsCore`). `ownerField` and `publicOutputs` are not hashed. The encoding is
byte-identical to today's 7-field `BoundParams`, so circuits and proving code compute it as before.
`hashBoundParams(BoundParamsCore)` returns it on-chain (same selector as the current `VerifierModule.hashBoundParams`),
and is how `BoundParamsCore` reaches the ABI and `types.ts`.

### `shield(requests, integrator, integratorBps)`

Per request with value `v`:

1. Protocol fee `p = floor(v * shieldFee / 10000)`; the caller's note commits `v − p`.
2. Integrator fee `i = floor(v * integratorBps / 10000)`, paid to `integrator` as a plain transfer **on top of** `v`,
   with an `IntegratorFee` event (linked to the caller's note) whenever `i > 0`, even if `p` is 0.
   `integratorBps ≤ MAX_INTEGRATOR_BPS` (500); `integrator == address(0)` requires `integratorBps == 0`.
3. The pool pulls exactly `v` (balance-delta checked: fee-on-transfer tokens revert) and the caller also transfers `i`.

Per token in the call (in order of first appearance), when the requests' `p` sum to more than zero:

1. One **fee note** is minted: value the sum, same token, `npk = Poseidon(feeNoteOwner, feeNonce)` with
   `feeNoteOwner` (the timelock) as a field element and `feeNonce` a single public counter per pool (across tokens),
   which then increments. Anyone can rebuild the witness. Its preimage is recorded (`preimageOf`,
   `PreimageRecorded`) and its leaf position recorded.
2. When the token is `usdc`, the sum is added to `cumulativeFeesCollected()` (`IFeeCollector`, read by armada-2's
   RevenueCounter). Non-USDC fee notes aren't counted; governance credits them with `addRevenue`.

One fee note per token, not per request, keeps a batch to one extra leaf per token and keeps fee releases (up to 8
notes per owned transaction) short. The caller's notes get a recorded leaf position but no recorded preimage (it is
in the `Shield` event); a commitment already in the pool reverts (see [Commitment uniqueness](#commitment-uniqueness)).

Events per call: `Shield` for the caller's notes (`fees[i] = p`, which links each note to its share), an
`IntegratorFee` per note with `i > 0`, then, if any fee note was minted, a second `Shield` for the fee notes (inserted
right after; fees and ciphertexts zero), a `PreimageRecorded` and a `ShieldFeeNote` per fee note.

Fee notes carry zero ciphertexts, which no wallet can decrypt. Scanners skip them but must still insert their
commitments, or their Merkle tree falls out of step with the pool's; that's why fee notes are in a `Shield` event
rather than one of their own. The stock Railgun engine already tolerates this (an invalid shield key yields no
shared key, and the note is treated as not addressed to the wallet); `@armada/sdk` should be checked to match.

### `transact` (plain)

- `ownerField` must be zero.
- `publicOutputs`: empty, or index-aligned with `commitments`. An entry with `npk == 0` is not disclosed; any other
  must hash to its commitment and is recorded (`preimageOf`, `PreimageRecorded`). Used for voluntary on-chain
  disclosure.
- Unshields: NORMAL pays `address(uint160(npk))`. REDIRECT is unsupported and reverts, as in PoolSol (it served the
  removed cross-chain path; the enum value stays for the ABI). The last commitment must equal the hash of
  `unshieldPreimage`. Unshields are free (`Unshield.fee == 0`). Paying the pool itself reverts.
- The ciphertext count equals the number of commitments, excluding the unshield output.
- Every inserted commitment's leaf position is recorded; one already in the pool reverts
  ([Commitment uniqueness](#commitment-uniqueness)).
- Returns no data. One `Transact` event per batch (pre-insertion position; unshield outputs excluded), one
  `Nullified` per transaction.

### `transactOwned` (contract-owned notes; the Nitro adjudicator)

- `ownerField == bytes32(uint256(uint160(msg.sender)))`.
- Every output is disclosed: `publicOutputs` index-aligned with `commitments`, each hashing to its commitment; all
  are recorded.
- No unshield, **except a fee release**: `msg.sender == feeNoteOwner` (the timelock) and the unshield recipient is
  `treasury`. This is how governance releases screened fee notes (up to 8 per transaction) to the treasury. No
  circuit change: unshield is a contract-level check and owned outputs are generic.
- A commitment already in the pool, or repeated in the batch, reverts ([Commitment uniqueness](#commitment-uniqueness)).
- No ciphertext-count rule, as in PoolSol: every output is disclosed and `TransactOwned` carries no ciphertexts, so
  `commitmentCiphertext` only enters the BoundParams hash. (`@armada/sdk` pads one placeholder per output anyway.)
- Returns no data. One `TransactOwned` per batch, one `Nullified` per transaction.

### Disclosure and owned-note views

- `preimageOf(commitment)`: the recorded preimage, all-zero if none.
- `leafPositionOf(commitment)`: `(treeNumber, startPosition)`; reverts if unrecorded.
- `ownedNullifierOf(owner, commitment)`: the nullifier an owner spends; reverts if unrecorded. **P-1 open:** PoolSol's
  `Poseidon(uint160(owner), startPosition)` leaves out the tree number, so the same owner's notes at the same index
  in two trees would share a nullifier. This must be settled before K-7: the fix is either the tree number in the
  owned nullifier (a circuit change) or a tree check on the adjudicator side.

### Commitment uniqueness

As in PoolSol, every inserted leaf (shield notes, fee notes, plain and owned outputs) gets a recorded leaf position,
and inserting a commitment that is already recorded reverts on every path. Each commitment therefore has exactly one
position and one owned nullifier; the adjudicator's owned-spend checks rely on that.

- The cost is liveness, not safety: a copy of a pending output that lands first makes the original revert. Resubmit
  with a fresh random (or through a private mempool).
- Storage: a position for every leaf, as PoolSol does. **P-1 open:** record positions only for disclosed outputs and
  fee notes (the only leaves the adjudicator reads), keeping the duplicate rule over that set, to save the storage on
  every shield and private output. Preimages are already recorded only for disclosed outputs and fee notes (PoolSol
  also records shield notes'; theirs are in the `Shield` event).

### Gasless shield (`IArmadaGaslessShield`)

The user signs, under domain `("ArmadaGaslessShield", "1", chainId, wrapper)`:

```
ShieldIntent(address user,bytes32 requestsHash,address integrator,uint16 integratorBps,uint256 deadline,uint256 nonce)
```

with `requestsHash = keccak256(abi.encode(shieldRequests))`. The relayer is paid by a note inside `shieldRequests`.
The permit covers the notes' total plus the integrator fees.

## Selectors

The four calls the Nitro adjudicator makes (BLS12-381, PoolSol layout). N-1 regenerates the adjudicator against
these; the vendored BN254 adjudicator's values are `0x407ae1b2` / `0x4b5d810b` for the two spend calls.

| Function | Selector |
|---|---|
| `transact(Transaction[])` | `0x6d5bf662` |
| `transactOwned(Transaction[])` | `0x620ee68a` |
| `preimageOf(bytes32)` | `0xaea84375` |
| `ownedNullifierOf(address,bytes32)` | `0x99962f02` |

The full table is in `src/generated/armadaPool.selectors.ts`.

## Reverts

Reverts are `require` strings (no custom errors). Existing, kept:

| Where | Strings |
|---|---|
| Router | `PrivacyPool: reentrant call`, `PrivacyPool: Only owner`, `PrivacyPool: Fee too high`, `PrivacyPool: cannot block USDC`, `PrivacyPool: not pending owner`, `PrivacyPool: Verification key not set` |
| Shield | `ShieldModule: No requests`, `ShieldModule: Invalid value`, `ShieldModule: Token blocked`, `ShieldModule: Invalid npk`, `ShieldModule: Invalid NFT value`, `ShieldModule: Only ERC20 supported`, `ShieldModule: Transfer failed` |
| Transact | `TransactModule: No transactions`, `TransactModule: Gas price too low`, `… Invalid Adapt Contract`, `… ChainID mismatch`, `… Invalid Merkle Root`, `… Invalid Ciphertext Length`, `… Invalid Unshield NPK`, `… Invalid Unshield Value`, `… Invalid Unshield Token`, `… Invalid Unshield Note`, `… Invalid Proof`, `… Note already spent`, `… Only ERC20 supported`, `… unshield to pool` |

Added by K-4 / K-7 (wording may change until those land): integrator fee above the cap, integrator fee without an
integrator, `ownerField` set on `transact`, `ownerField` not the caller on `transactOwned`, an output not disclosed
or not matching its commitment, a REDIRECT unshield, an owned unshield that isn't a timelock-to-treasury fee
release, a duplicate commitment, an unrecorded commitment in `leafPositionOf` / `ownedNullifierOf`, an unregistered
owned shape.

## Consumers

| Lane | Work | Uses |
|---|---|---|
| SDK | S-3 (new pool interface), S-5 (Nitro owned path) | ABI, types, BoundParams hashing (`BoundParamsCore`, `hashBoundParams`), fee-note derivation, skipping fee-note ciphertexts |
| Relayer | R-2 | `transact` / gasless ABI, revert strings |
| App | I-3 | ABI, events |
| Adjudicator | N-1 (BLS regeneration) | the four selectors, struct layout |
| Disclosure | D-2 | events, `preimageOf`, `leafPositionOf` |

## Changelog

- **0.1.0-draft.2** (2026-12-22): review fixes.
  - **Breaking:** `ShieldFeeNote` is now `(feeNonce, feeCommitment, token indexed, protocolFee)`, one per token per
    call (fee notes aggregate a call's per-request fees); the integrator fields moved to a new `IntegratorFee` event,
    emitted whenever an integrator fee is paid.
  - Added `hashBoundParams(BoundParamsCore)`, which publishes `BoundParamsCore` in the ABI and `types.ts`.
  - Commitment uniqueness spelled out (PoolSol's rule): every leaf's position is recorded and a commitment already in
    the pool reverts on every path. Recording only disclosed outputs and fee notes is listed as a P-1 question.
  - REDIRECT unshields revert, as in PoolSol (the enum value stays). `transactOwned` has no ciphertext-count rule, as
    in PoolSol (closes P-1 item 3). A `publicOutputs` entry with `npk == 0` is defined as "not disclosed".
  - **Breaking (TS):** enum constants are `bigint`; fixed-size arrays are tuple types; `src/generated/index.ts`
    re-exports the generated modules; generated files carry ABOUTME headers.

- **0.1.0-draft.1** (2026-12-22): first draft for review. PoolSol layout (9-field `BoundParams`, 6-field
  `Transaction`) on BLS12-381 points; shielded fee notes owned by the timelock; `integratorBps`; owned views; key
  views for K-8; P-1 items open.
