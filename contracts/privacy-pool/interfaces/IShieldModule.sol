// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "../types/PoolTypes.sol";

/**
 * @title IShieldModule
 * @notice Interface for the ShieldModule - handles shield operations
 * @dev Called via delegatecall from PrivacyPool router
 */
interface IShieldModule {
    /**
     * @notice Emitted when tokens are shielded into the privacy pool
     * @param treeNumber The merkle tree number
     * @param startPosition Starting leaf index
     * @param commitments The commitment preimages
     * @param shieldCiphertext Encrypted data for recipients
     * @param fees Fees charged for each shield
     */
    event Shield(
        uint256 treeNumber,
        uint256 startPosition,
        CommitmentPreimage[] commitments,
        ShieldCiphertext[] shieldCiphertext,
        uint256[] fees
    );

    /**
     * @notice Shield tokens into the pool
     * @dev Transfers tokens from sender, creates commitments, inserts into merkle tree
     * @param _shieldRequests Array of shield requests to process
     * @param integrator Integrator address (address(0) for none); no integrator fee is charged or paid
     */
    function shield(ShieldRequest[] calldata _shieldRequests, address integrator) external;
}
