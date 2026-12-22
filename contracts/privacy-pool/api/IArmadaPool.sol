// SPDX-License-Identifier: MIT
// ABOUTME: The launch privacy pool's published external interface (#680): spend paths, the Nitro owned
// ABOUTME: path, shielded fee notes, views and events that the SDK, relayer, app and adjudicator build on.
pragma solidity ^0.8.17;

import "./ArmadaPoolTypes.sol";

/// @title IArmadaPool
/// @notice External interface of the launch privacy pool: single chain, BLS12-381 Groth16, no pause,
///         protocol fees minted as shielded notes owned by the governance timelock.
/// @dev Target surface for K-4 / K-7 / K-8 / K-9; the current `PrivacyPool` does not implement it yet.
///      Selectors of `transact`, `transactOwned`, `preimageOf` and `ownedNullifierOf` are what the
///      Nitro adjudicator calls (pinned in `test-foundry/ArmadaPoolInterface.t.sol`). Reverts are
///      `require` strings, listed in `pool-interface/README.md`. Items still open with the Nitro lane
///      (P-1, #679) are marked "P-1 open"; their defaults follow PoolSol.
interface IArmadaPool is IArmadaPoolTypes {
    // ══════════════════════════════════════════════════════════════════════════
    // EVENTS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice Notes inserted by a `shield` call, from the PRE-insertion tree position.
    /// @dev One event for the caller's notes (each `commitments[i]` carries the value after the
    ///      protocol fee; `fees[i]` is that fee), then, if any fee note is minted, a second `Shield`
    ///      event listing the fee notes (one per token, fees all zero, ciphertexts zero), inserted
    ///      right after. No wallet can decrypt a fee note's zero ciphertext, so scanners skip it, but
    ///      they must still insert its commitment to stay in step with the tree.
    event Shield(
        uint256 treeNumber,
        uint256 startPosition,
        CommitmentPreimage[] commitments,
        ShieldCiphertext[] shieldCiphertext,
        uint256[] fees
    );

    /// @notice Commitments inserted by a `transact` batch (unshield outputs excluded), from the
    ///         PRE-insertion position. One event per batch.
    event Transact(uint256 treeNumber, uint256 startPosition, bytes32[] hash, CommitmentCiphertext[] ciphertext);

    /// @notice Commitments inserted by a `transactOwned` batch (unshield output excluded), from the
    ///         PRE-insertion position. One event per batch.
    event TransactOwned(uint256 treeNumber, uint256 startPosition, bytes32[] hash);

    /// @notice Nullifiers spent by one transaction (plain or owned).
    event Nullified(uint16 treeNumber, bytes32[] nullifier);

    /// @notice Tokens paid out by an unshield. `fee` is always 0 (unshields are free).
    event Unshield(address to, TokenData token, uint256 amount, uint256 fee);

    /// @notice A commitment's preimage was recorded and is readable with `preimageOf`.
    /// @dev Recorded for every disclosed output: owned outputs, `publicOutputs` entries with a
    ///      non-zero npk on the plain path, and every fee note.
    event PreimageRecorded(bytes32 commitment);

    /// @notice A protocol fee note was minted: one per token per `shield` call whose fees in that
    ///         token sum to more than zero.
    /// @dev The caller's notes that paid it are the same call's `Shield` entries in `token`; each
    ///      entry's `fees[i]` is its share.
    /// @param feeNonce The nonce in the fee note's npk: `Poseidon(feeNoteOwner, feeNonce)`.
    /// @param feeCommitment The fee note's commitment.
    /// @param token Token of the fee note and of the notes that paid it.
    /// @param protocolFee The fee note's value: the sum of the call's per-request protocol fees in `token`.
    event ShieldFeeNote(uint256 feeNonce, bytes32 feeCommitment, address indexed token, uint256 protocolFee);

    /// @notice An integrator fee was paid for one shielded note, as a plain transfer on top of its value.
    /// @dev Emitted whenever the fee is above zero, whether or not a protocol fee was charged.
    /// @param integrator The integrator named by the call.
    /// @param token Token paid (the note's token).
    /// @param shieldCommitment The commitment of the caller's note that paid the fee.
    /// @param amount `integratorBps` of the note's requested value, floored.
    event IntegratorFee(
        address indexed integrator,
        address indexed token,
        bytes32 indexed shieldCommitment,
        uint256 amount
    );

    event ShieldFeeSet(uint120 feeBps);
    event AddToBlocklist(address indexed token);
    event RemoveFromBlocklist(address indexed token);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // ══════════════════════════════════════════════════════════════════════════
    // SPEND PATHS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice Shield one or more ERC20 notes in one atomic batch.
    /// @dev Per request with value `v` (all checked before any token moves):
    ///      - protocol fee `p = v * shieldFee / 10000` (floor); the caller's note commits `v - p`;
    ///      - integrator fee `i = v * integratorBps / 10000` (floor), pulled from the caller and paid
    ///        to `integrator` on top of `v`, with an `IntegratorFee` event when `i > 0`; requires
    ///        `integratorBps <= MAX_INTEGRATOR_BPS`, and `integratorBps == 0` when
    ///        `integrator == address(0)`;
    ///      - the pool pulls exactly `v` (balance-delta checked, so fee-on-transfer tokens revert).
    ///      Per token in the call (in order of first appearance), when the requests' `p` sum to more
    ///      than zero: one fee note of that sum, owned by `feeNoteOwner`, with
    ///      `npk = Poseidon(feeNoteOwner, feeNonce)` (`feeNonce` then increments); its preimage and
    ///      leaf position are recorded and `ShieldFeeNote` announces it. When the token is `usdc`, the
    ///      sum is added to `cumulativeFeesCollected()`.
    ///      The caller's notes get a recorded leaf position but no recorded preimage (it is in the
    ///      `Shield` event). A commitment already in the pool reverts (see `leafPositionOf`).
    ///      Shielding never pauses. Blocklisted tokens revert; USDC can't be blocklisted.
    /// @param requests Notes to shield (gross values), processed in order.
    /// @param integrator Integrator paid `integratorBps` of each request (zero for none).
    /// @param integratorBps Integrator fee in basis points, at most `MAX_INTEGRATOR_BPS` (500).
    function shield(ShieldRequest[] calldata requests, address integrator, uint16 integratorBps) external;

    /// @notice Execute a batch of plain (key-owned) private transactions: transfers and unshields.
    /// @dev Public inputs per transaction: `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M]]`,
    ///      against the plain key for shape (N, M). `ownerField` must be zero. `publicOutputs` is empty
    ///      or index-aligned with `commitments`; an entry with `npk == 0` is not disclosed, and any other
    ///      must hash to its commitment and is recorded. A REDIRECT unshield reverts (as in PoolSol);
    ///      NORMAL pays `address(uint160(unshieldPreimage.npk))`. Every inserted commitment's leaf position is recorded, and one already in the
    ///      pool reverts (see `leafPositionOf`). Returns no data (the adjudicator requires empty return
    ///      data). Never pauses.
    function transact(Transaction[] calldata transactions) external;

    /// @notice Execute a batch of contract-owned spends (the Nitro owned path).
    /// @dev Per transaction:
    ///      - `ownerField == bytes32(uint256(uint160(msg.sender)))`;
    ///      - public inputs `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M], ownerField]`
    ///        (N+M+3) against the owned key for shape (N, M) (P-1 open: input layout);
    ///      - every output is disclosed: `publicOutputs` index-aligned with `commitments`, each hashing
    ///        to its commitment; all are recorded;
    ///      - no unshield, except a fee release: `msg.sender == feeNoteOwner` (the governance
    ///        timelock) and the unshield recipient is `treasury`;
    ///      - no ciphertext-count rule (as in PoolSol): every output is disclosed and `TransactOwned`
    ///        carries no ciphertexts, so `commitmentCiphertext` only enters the BoundParams hash;
    ///      - a commitment already in the pool, or repeated in the batch, reverts, as on every path
    ///        (see `leafPositionOf`).
    ///      Returns no data. Never pauses.
    function transactOwned(Transaction[] calldata transactions) external;

    // ══════════════════════════════════════════════════════════════════════════
    // DISCLOSURE AND OWNED-NOTE VIEWS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice The recorded preimage of a disclosed commitment; all-zero if none was recorded.
    function preimageOf(bytes32 commitment) external view returns (CommitmentPreimage memory);

    /// @notice Tree and leaf index of a commitment's leaf. Reverts for an unrecorded commitment.
    /// @dev Recorded for every inserted leaf: shield notes, fee notes, and plain and owned outputs.
    ///      Inserting a commitment that is already recorded reverts on every path, so each commitment
    ///      has exactly one position (PoolSol's rule; the adjudicator's owned-spend checks rely on it).
    ///      A copy of a pending output, landing first, makes that transaction revert; resubmit with a
    ///      fresh random. P-1 open: record only disclosed outputs and fee notes (the leaves the
    ///      adjudicator reads), keeping the duplicate rule over that set, to save storage on every
    ///      shield and private output.
    function leafPositionOf(bytes32 commitment) external view returns (LeafPosition memory);

    /// @notice The nullifier `owner` spends for an owned note. Reverts for an unrecorded commitment.
    /// @dev P-1 open: formula. PoolSol uses `Poseidon(uint160(owner), startPosition)` without the tree
    ///      number, which collides across trees for the same owner and leaf index. Must be settled
    ///      before K-7.
    function ownedNullifierOf(address owner, bytes32 commitment) external view returns (bytes32);

    // ══════════════════════════════════════════════════════════════════════════
    // TREE VIEWS
    // ══════════════════════════════════════════════════════════════════════════

    function merkleRoot() external view returns (bytes32);
    function treeNumber() external view returns (uint256);
    function nextLeafIndex() external view returns (uint256);
    function rootHistory(uint256 tree, bytes32 root) external view returns (bool);
    function nullifiers(uint256 tree, bytes32 nullifier) external view returns (bool);

    // ══════════════════════════════════════════════════════════════════════════
    // FEE, OWNER AND TOKEN VIEWS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice USDC, the pool's core asset (never blocklistable; counted by `cumulativeFeesCollected`).
    function usdc() external view returns (address);
    /// @notice The governance treasury: the only recipient of a fee-release unshield. Immutable.
    function treasury() external view returns (address);
    /// @notice Owner of every protocol fee note: the governance timelock. Immutable.
    function feeNoteOwner() external view returns (address);
    /// @notice Next fee-note nonce (one counter per pool, across tokens).
    function feeNonce() external view returns (uint256);
    /// @notice Protocol fee in basis points, set by the owner, at most `MAX_SHIELD_FEE_BPS`.
    function shieldFee() external view returns (uint120);
    /// @notice Cap on `shieldFee`: 1000 (10%).
    function MAX_SHIELD_FEE_BPS() external view returns (uint256);
    /// @notice Cap on a shield's `integratorBps`: 500 (5%). Immutable.
    function MAX_INTEGRATOR_BPS() external view returns (uint256);
    /// @notice Cumulative USDC protocol fees minted as fee notes (IFeeCollector; monotonic).
    function cumulativeFeesCollected() external view returns (uint256);
    function tokenBlocklist(address token) external view returns (bool);
    function owner() external view returns (address);
    function pendingOwner() external view returns (address);

    // ══════════════════════════════════════════════════════════════════════════
    // VERIFICATION KEYS (fixed at deploy, K-8)
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice The plain key for shape (nullifiers, commitments). Reverts for an unregistered shape.
    function getVerificationKey(uint256 nullifiers, uint256 commitments) external view returns (VerifyingKey memory);
    /// @notice The owned key for shape (nullifiers, commitments). Reverts for an unregistered shape.
    function getOwnedVerificationKey(uint256 nullifiers, uint256 commitments) external view returns (VerifyingKey memory);
    /// @notice Code hash of the plain key's data contract, for comparison against the ceremony output.
    function verificationKeyCodeHash(uint256 nullifiers, uint256 commitments) external view returns (bytes32);
    /// @notice Code hash of the owned key's data contract.
    function ownedVerificationKeyCodeHash(uint256 nullifiers, uint256 commitments) external view returns (bytes32);
    /// @notice Whether `transaction`'s proof verifies under its plain key.
    function verify(Transaction calldata transaction) external view returns (bool);
    /// @notice Whether `transaction`'s proof verifies under its owned key.
    function verifyOwned(Transaction calldata transaction) external view returns (bool);
    /// @notice The proof's BoundParams public input: `uint256(keccak256(abi.encode(core))) % r`, where
    ///         r is the BLS12-381 scalar field. A reference for provers and relayers.
    /// @dev Same ABI types, and so the same selector, as the current `VerifierModule.hashBoundParams`.
    function hashBoundParams(BoundParamsCore calldata core) external pure returns (uint256);

    // ══════════════════════════════════════════════════════════════════════════
    // OWNER ACTIONS (the owner is the governance timelock)
    // ══════════════════════════════════════════════════════════════════════════

    function setShieldFee(uint120 feeBps) external;
    function addToBlocklist(address[] calldata tokens) external;
    function removeFromBlocklist(address[] calldata tokens) external;
    function transferOwnership(address newOwner) external;
    function acceptOwnership() external;
}
