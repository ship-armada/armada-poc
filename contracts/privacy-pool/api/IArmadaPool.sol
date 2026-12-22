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
    ///      event listing the fee notes (fees all zero, ciphertexts zero), inserted right after.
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
    /// @dev Emitted for every disclosed output: owned outputs, non-empty `publicOutputs` on the
    ///      plain path, and every fee note.
    event PreimageRecorded(bytes32 commitment);

    /// @notice A protocol fee note was minted for one shielded note.
    /// @param feeNonce The nonce in the fee note's npk: `Poseidon(feeNoteOwner, feeNonce)`.
    /// @param feeCommitment The fee note's commitment.
    /// @param shieldCommitment The commitment of the caller's note that paid the fee.
    /// @param token Token of both notes.
    /// @param protocolFee The fee note's value (`shieldFee` bps of the requested value, floored).
    /// @param integrator The integrator named by the call (zero for none).
    /// @param integratorFee Paid to `integrator` as a plain transfer, on top of the requested value.
    event ShieldFeeNote(
        uint256 feeNonce,
        bytes32 feeCommitment,
        bytes32 indexed shieldCommitment,
        address indexed token,
        uint256 protocolFee,
        address indexed integrator,
        uint256 integratorFee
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
    ///      - if `p > 0`, a fee note of value `p`, same token, owned by `feeNoteOwner`, with
    ///        `npk = Poseidon(feeNoteOwner, feeNonce)` (`feeNonce` then increments); its preimage
    ///        is recorded and `ShieldFeeNote` links it to the caller's note;
    ///      - integrator fee `i = v * integratorBps / 10000` (floor), pulled from the caller and paid
    ///        to `integrator` on top of `v`; requires `integratorBps <= MAX_INTEGRATOR_BPS`, and
    ///        `integratorBps == 0` when `integrator == address(0)`;
    ///      - the pool pulls exactly `v` (balance-delta checked, so fee-on-transfer tokens revert);
    ///      - when the token is `usdc`, `p` is added to `cumulativeFeesCollected()`.
    ///      Shielding never pauses. Blocklisted tokens revert; USDC can't be blocklisted.
    /// @param requests Notes to shield (gross values), processed in order.
    /// @param integrator Integrator paid `integratorBps` of each request (zero for none).
    /// @param integratorBps Integrator fee in basis points, at most `MAX_INTEGRATOR_BPS` (500).
    function shield(ShieldRequest[] calldata requests, address integrator, uint16 integratorBps) external;

    /// @notice Execute a batch of plain (key-owned) private transactions: transfers and unshields.
    /// @dev Public inputs per transaction: `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M]]`,
    ///      against the plain key for shape (N, M). `ownerField` must be zero. `publicOutputs` is empty
    ///      or index-aligned with `commitments`; each non-empty entry must hash to its commitment and
    ///      is recorded. Returns no data (the adjudicator requires empty return data). Never pauses.
    function transact(Transaction[] calldata transactions) external;

    /// @notice Execute a batch of contract-owned spends (the Nitro owned path).
    /// @dev Per transaction:
    ///      - `ownerField == bytes32(uint256(uint160(msg.sender)))`;
    ///      - public inputs `[merkleRoot, boundParamsHash, nullifiers[N], commitments[M], ownerField]`
    ///        (N+M+3) against the owned key for shape (N, M) (P-1 open: input layout);
    ///      - every output is disclosed: `publicOutputs` index-aligned with `commitments`, each hashing
    ///        to its commitment; all are recorded;
    ///      - no unshield, except a fee release: `msg.sender == feeNoteOwner` (the governance
    ///        timelock) and the unshield recipient is `treasury`. The ciphertext count excludes the
    ///        unshield output, as on the plain path (P-1 open: ciphertext rule);
    ///      - duplicate commitments revert (P-1 open).
    ///      Returns no data. Never pauses.
    function transactOwned(Transaction[] calldata transactions) external;

    // ══════════════════════════════════════════════════════════════════════════
    // DISCLOSURE AND OWNED-NOTE VIEWS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice The recorded preimage of a disclosed commitment; all-zero if none was recorded.
    function preimageOf(bytes32 commitment) external view returns (CommitmentPreimage memory);

    /// @notice Tree and leaf index of a recorded commitment. Reverts for an unrecorded commitment.
    /// @dev P-1 open: whether positions are recorded for every leaf (PoolSol) or only for disclosed
    ///      outputs.
    function leafPositionOf(bytes32 commitment) external view returns (LeafPosition memory);

    /// @notice The nullifier `owner` spends for an owned note. Reverts for an unrecorded commitment.
    /// @dev P-1 open: formula. PoolSol uses `Poseidon(uint160(owner), startPosition)` without the tree
    ///      number, which collides across trees for the same owner and leaf index.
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

    // ══════════════════════════════════════════════════════════════════════════
    // OWNER ACTIONS (the owner is the governance timelock)
    // ══════════════════════════════════════════════════════════════════════════

    function setShieldFee(uint120 feeBps) external;
    function addToBlocklist(address[] calldata tokens) external;
    function removeFromBlocklist(address[] calldata tokens) external;
    function transferOwnership(address newOwner) external;
    function acceptOwnership() external;
}
