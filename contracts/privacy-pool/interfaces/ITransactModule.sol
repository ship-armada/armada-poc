// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "../types/PoolTypes.sol";

/**
 * @title ITransactModule
 * @notice Interface for the TransactModule - handles transact and unshield operations
 * @dev Called via delegatecall from PrivacyPool router
 */
interface ITransactModule {
    /**
     * @notice Emitted when a private transaction is processed
     * @param treeNumber The merkle tree number
     * @param startPosition Starting leaf index for new commitments
     * @param hash Array of commitment hashes
     * @param ciphertext Encrypted data for recipients
     */
    event Transact(
        uint256 treeNumber,
        uint256 startPosition,
        bytes32[] hash,
        CommitmentCiphertext[] ciphertext
    );

    /**
     * @notice Emitted when tokens are unshielded from the privacy pool
     * @param to Recipient address
     * @param token Token data
     * @param amount Amount unshielded (after fees)
     * @param fee Fee charged
     */
    event Unshield(address to, TokenData token, uint256 amount, uint256 fee);

    /**
     * @notice Emitted when nullifiers are spent
     * @param treeNumber The merkle tree number
     * @param nullifier Array of spent nullifiers
     */
    event Nullified(uint16 treeNumber, bytes32[] nullifier);

    /**
     * @notice Execute private transactions (transfers and/or unshields)
     * @dev Validates proofs, nullifies inputs, creates new commitments
     *      For unshields, transfers tokens to the recipient
     *
     * @param _transactions Array of transactions to process
     */
    function transact(Transaction[] calldata _transactions) external;
}
