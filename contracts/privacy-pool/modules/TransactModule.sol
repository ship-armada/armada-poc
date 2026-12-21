// SPDX-License-Identifier: MIT
// ABOUTME: Transact logic module for the privacy pool (private transfers and unshields).
// ABOUTME: Executes exclusively via delegatecall from the PrivacyPool router, so all state
// ABOUTME: lives in the router's storage (see PrivacyPoolStorage).
pragma solidity ^0.8.17;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import "../storage/PrivacyPoolStorage.sol";
import "../interfaces/ITransactModule.sol";
import "../interfaces/IMerkleModule.sol";
import "../interfaces/IVerifierModule.sol";
import "../types/PoseidonLibs.sol";
import "../../governance/IShieldPauseController.sol";

/// @title TransactModule
/// @notice Entry-point logic for spending pool notes (behavior spec section 8).
/// @dev Two flows are covered:
///        1. Private transfer — `transact` with no unshield output; new notes only.
///        2. Unshield — `transact` with a NORMAL or REDIRECT unshield; the payout
///           is a plain ERC20 transfer to the address encoded in the note (deviation D-4:
///           no recipient callback hook).
///      Both flows validate the proof through the router's own `verify` (spec section 9.3),
///      mark nullifiers before any value moves, and record `lastEventBlock` for wallet
///      sync. Unshields are always free (deviation D-2).
contract TransactModule is PrivacyPoolStorage, ITransactModule {
    using SafeERC20 for IERC20;

    /// @notice Executes a batch of private transactions (transfers and/or unshields).
    /// @dev Ordering is pinned by spec section 8.1: validate and nullify every transaction
    ///      FIRST, pay out unshields only after all nullifiers are marked, then insert the
    ///      accumulated commitments as one tree batch. The `Transact` event carries the
    ///      PRE-insertion tree position (rollover-aware, spec §5.5). An emergency pause blocks everything;
    ///      withdraw-only mode blocks pure transfers while letting unshields through.
    /// @param _transactions Transactions to process, in order. The batch is atomic.
    function transact(Transaction[] calldata _transactions) external override onlyDelegatecall {
        require(_transactions.length > 0, "TransactModule: No transactions");

        // Emergency pause blocks ALL operations including unshields — the only scenario
        // in which unshields can be paused.
        _requireNotEmergencyPaused();

        // Withdraw-only mode blocks pure private transfers; unshield transactions are
        // always allowed so users can exit.
        _requireNotWithdrawOnly(_transactions);

        // Total new commitments across the batch, excluding unshield outputs
        uint256 commitmentsCount = _sumCommitments(_transactions);

        // Create accumulators
        bytes32[] memory commitmentHashes = new bytes32[](commitmentsCount);
        CommitmentCiphertext[] memory ciphertext = new CommitmentCiphertext[](commitmentsCount);
        uint256 commitmentsStartOffset = 0;

        // First pass: validate and nullify all transactions
        for (uint256 i = 0; i < _transactions.length; i++) {
            // Validate transaction
            (bool valid, string memory reason) = _validateTransaction(_transactions[i]);
            require(valid, string(abi.encodePacked("TransactModule: ", reason)));

            // Nullify inputs and accumulate commitments
            commitmentsStartOffset = _accumulateAndNullify(
                _transactions[i],
                commitmentHashes,
                commitmentsStartOffset,
                ciphertext
            );
        }

        // Second pass: process unshields (after all nullifiers are marked)
        for (uint256 i = 0; i < _transactions.length; i++) {
            if (_transactions[i].boundParams.unshield != UnshieldType.NONE) {
                _transferTokenOut(_transactions[i].unshieldPreimage);
            }
        }

        // Insert new commitments into merkle tree
        if (commitmentsCount > 0) {
            (uint256 insertionTreeNumber, uint256 insertionStartIndex) = IMerkleModule(address(this))
                .getInsertionTreeNumberAndStartingIndex(commitmentsCount);

            // Announce the new notes for wallet sync
            emit Transact(insertionTreeNumber, insertionStartIndex, commitmentHashes, ciphertext);

            // Append the leaves to the tree via the router's self-call gate
            IMerkleModule(address(this)).insertLeaves(commitmentHashes);
        }

        // Record the liveness marker for wallet sync
        lastEventBlock = block.number;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // INTERNAL VALIDATION
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice Runs the pinned validation sequence for one transaction (spec section 8.3).
    /// @dev Check order is consensus-relevant: gas floor, adapt-contract binding, chain ID,
    ///      merkle root membership, ciphertext/commitment length consistency, unshield
    ///      output hash, and finally the SNARK proof via the router's `verify`. For a
    ///      REDIRECT unshield the output hash is recomputed with the submitting caller's
    ///      address in place of the note's npk, binding the transaction to its submitter
    ///      (the payout itself still goes to the address encoded in the preimage).
    /// @param _transaction The transaction to validate.
    /// @return valid Whether the transaction passed all checks.
    /// @return reason The failure reason when invalid (callers prefix the module name).
    function _validateTransaction(
        Transaction calldata _transaction
    ) internal view returns (bool valid, string memory reason) {
        // Gas floor for legacy-fee transactions
        if (tx.gasprice < _transaction.boundParams.minGasPrice) {
            return (false, "Gas price too low");
        }

        // An adapt contract may only be bound by the adapt contract itself
        if (
            _transaction.boundParams.adaptContract != address(0) &&
            _transaction.boundParams.adaptContract != msg.sender
        ) {
            return (false, "Invalid Adapt Contract");
        }

        // Check chain ID
        if (_transaction.boundParams.chainID != block.chainid) {
            return (false, "ChainID mismatch");
        }

        // The merkle root must be a known root of the referenced tree
        if (!rootHistory[_transaction.boundParams.treeNumber][_transaction.merkleRoot]) {
            return (false, "Invalid Merkle Root");
        }

        // Validate unshield if present
        if (_transaction.boundParams.unshield != UnshieldType.NONE) {
            // The unshield output is excluded from the ciphertext array
            if (_transaction.boundParams.commitmentCiphertext.length != _transaction.commitments.length - 1) {
                return (false, "Invalid Ciphertext Length");
            }

            // The unshield note must be well-formed. Poseidon reduces its inputs mod the field, so
            // npk and npk + k*q hash identically yet truncate to different payout addresses — only a
            // canonical npk is bound by the hash check below. A zero-value unshield moves nothing.
            if (uint256(_transaction.unshieldPreimage.npk) >= SNARK_SCALAR_FIELD) {
                return (false, "Invalid Unshield NPK");
            }
            if (_transaction.unshieldPreimage.value == 0) {
                return (false, "Invalid Unshield Value");
            }
            // An ERC-20 note's tokenSubID is not hashed, so only the canonical 0 is accepted; any
            // other value would surface unchecked in the Unshield event.
            if (
                _transaction.unshieldPreimage.token.tokenType == TokenType.ERC20 &&
                _transaction.unshieldPreimage.token.tokenSubID != 0
            ) {
                return (false, "Invalid Unshield Token");
            }

            // Verify unshield preimage hash
            bytes32 hash;
            if (_transaction.boundParams.unshield == UnshieldType.REDIRECT) {
                // Redirect: bind the output hash to the submitting caller
                hash = _hashCommitment(CommitmentPreimage({
                    npk: bytes32(uint256(uint160(msg.sender))),
                    token: _transaction.unshieldPreimage.token,
                    value: _transaction.unshieldPreimage.value
                }));
            } else {
                hash = _hashCommitment(_transaction.unshieldPreimage);
            }

            // Hash must match last commitment
            if (hash != _transaction.commitments[_transaction.commitments.length - 1]) {
                return (false, "Invalid Unshield Note");
            }
        } else {
            // No unshield: every commitment carries a ciphertext
            if (_transaction.boundParams.commitmentCiphertext.length != _transaction.commitments.length) {
                return (false, "Invalid Ciphertext Length");
            }
        }

        // Verify the SNARK proof through the router's own verification entry point
        if (!IVerifierModule(address(this)).verify(_transaction)) {
            return (false, "Invalid Proof");
        }

        return (true, "");
    }

    /// @notice Marks a transaction's nullifiers as spent and copies its non-unshield
    ///         commitments into the batch accumulators.
    /// @dev Nullifiers are scoped to the transaction's bound tree number; reusing one
    ///      reverts. `Nullified` is emitted even for an empty nullifier array.
    /// @param _transaction The transaction to process.
    /// @param _commitments Commitment-hash accumulator.
    /// @param _startOffset Current write offset into the accumulators.
    /// @param _ciphertext Ciphertext accumulator.
    /// @return The write offset after this transaction's entries.
    function _accumulateAndNullify(
        Transaction calldata _transaction,
        bytes32[] memory _commitments,
        uint256 _startOffset,
        CommitmentCiphertext[] memory _ciphertext
    ) internal returns (uint256) {
        // Nullify each nullifier
        for (uint256 i = 0; i < _transaction.nullifiers.length; i++) {
            bytes32 nullifier = _transaction.nullifiers[i];
            uint16 treeNum = _transaction.boundParams.treeNumber;

            require(!nullifiers[treeNum][nullifier], "TransactModule: Note already spent");
            nullifiers[treeNum][nullifier] = true;
        }

        // Emit nullified event
        emit Nullified(_transaction.boundParams.treeNumber, _transaction.nullifiers);

        // Accumulate commitments (excluding unshield output)
        uint256 ciphertextLength = _transaction.boundParams.commitmentCiphertext.length;
        for (uint256 i = 0; i < ciphertextLength; i++) {
            _commitments[_startOffset + i] = _transaction.commitments[i];
            _ciphertext[_startOffset + i] = _transaction.boundParams.commitmentCiphertext[i];
        }

        return _startOffset + ciphertextLength;
    }

    /// @notice Pays out a local unshield (spec section 8.5).
    /// @dev Plain ERC20 transfer to the address encoded in the note's npk; no callback is
    ///      attempted on contract recipients (deviation D-4). Unshields are free, so the
    ///      event's fee field is hard-coded to zero (deviation D-2).
    /// @param _note The unshield output note, with the recipient encoded in `npk`.
    function _transferTokenOut(CommitmentPreimage calldata _note) internal {
        require(_note.token.tokenType == TokenType.ERC20, "TransactModule: Only ERC20 supported");

        IERC20 token = IERC20(_note.token.tokenAddress);

        // Get recipient from npk (address encoded as bytes32)
        address recipient = address(uint160(uint256(_note.npk)));

        // Never unshield to the pool itself: a pool->pool payout would burn the note while the
        // tokens stay in the pool with no note backing them, stranding the value. No legitimate
        // unshield targets the pool address (issue #364).
        require(recipient != address(this), "TransactModule: unshield to pool");

        // Pay the full preimage value; the trailing zero keeps the 4-field event shape.
        token.safeTransfer(recipient, _note.value);
        emit Unshield(recipient, _note.token, _note.value, 0);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // INTERNAL HELPERS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice Sums the new-commitment counts across a batch, excluding unshield outputs
    ///         (the ciphertext count, not the commitment count — spec section 8.1 step 4).
    function _sumCommitments(Transaction[] calldata _transactions) internal pure returns (uint256) {
        uint256 total = 0;
        for (uint256 i = 0; i < _transactions.length; i++) {
            total += _transactions[i].boundParams.commitmentCiphertext.length;
        }
        return total;
    }

    /// @notice Computes the commitment leaf hash (spec section 2.2).
    function _hashCommitment(CommitmentPreimage memory _note) internal pure returns (bytes32) {
        return PoseidonT4.poseidon([
            _note.npk,
            _getTokenID(_note.token),
            bytes32(uint256(_note.value))
        ]);
    }

    /// @notice Derives the field-element token identifier (spec section 2.2).
    /// @dev ERC20 tokens are identified by their address, zero-extended. Other token
    ///      types hash the full token data into the field (currently unreachable — both
    ///      token in/out paths require ERC20).
    function _getTokenID(TokenData memory _tokenData) internal pure returns (bytes32) {
        if (_tokenData.tokenType == TokenType.ERC20) {
            return bytes32(uint256(uint160(_tokenData.tokenAddress)));
        }
        return bytes32(uint256(keccak256(abi.encode(_tokenData))) % SNARK_SCALAR_FIELD);
    }

    /// @notice Reverts while the emergency pause is active. No-op if no pause contract is
    ///         set or the emergency window is not open. This is the only check that can
    ///         block unshields: the post-wind-down emergency pause, if the wired controller
    ///         enables one (Launch 1's ShieldPauseController has it disabled, #589).
    function _requireNotEmergencyPaused() internal view {
        if (shieldPauseContract == address(0)) return;
        require(
            !IShieldPauseController(shieldPauseContract).emergencyPaused(),
            "TransactModule: emergency paused"
        );
    }

    /// @notice Reverts if the pool is in withdraw-only mode and any transaction in the
    ///         batch is a pure transfer (no unshield output). No-op if no pause contract
    ///         is set or withdraw-only mode is inactive.
    function _requireNotWithdrawOnly(Transaction[] calldata _transactions) internal view {
        if (shieldPauseContract == address(0)) return;
        if (!IShieldPauseController(shieldPauseContract).withdrawOnlyMode()) return;

        for (uint256 i = 0; i < _transactions.length; i++) {
            require(
                _transactions[i].boundParams.unshield != UnshieldType.NONE,
                "TransactModule: withdraw only"
            );
        }
    }
}
