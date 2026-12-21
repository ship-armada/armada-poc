// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "../types/PoolTypes.sol";

/**
 * @title IPrivacyPool
 * @notice Interface for the PrivacyPool contract
 * @dev Main entry point for privacy pool operations
 */
interface IPrivacyPool {
    // ══════════════════════════════════════════════════════════════════════════
    // EVENTS
    // ══════════════════════════════════════════════════════════════════════════

    event AddToBlocklist(address indexed token);
    event RemoveFromBlocklist(address indexed token);

    /// @notice Emitted when shield pause controller contract is set
    event ShieldPauseContractSet(address indexed shieldPauseContract);

    /// @notice Emitted when fee module is set
    event FeeModuleSet(address indexed feeModule);

    /// @notice Emitted when the flat shield fee (emergency flat-fee mode, D-24) is set
    event ShieldFeeSet(uint120 feeBps);

    /// @notice Emitted when the governance adapter registry is set (set-once, issue #370)
    event AdapterRegistrySet(address indexed adapterRegistry);

    /// @notice Emitted when the owner proposes a new owner (address(0) cancels a pending proposal)
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);

    /// @notice Emitted when the proposed owner accepts and ownership moves
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // ══════════════════════════════════════════════════════════════════════════
    // INITIALIZATION
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Initialize the PrivacyPool contract
     * @param _shieldModule Address of ShieldModule implementation
     * @param _transactModule Address of TransactModule implementation
     * @param _merkleModule Address of MerkleModule implementation
     * @param _verifierModule Address of VerifierModule implementation
     * @param _usdc USDC token address
     * @param _owner Contract owner
     * @param _treasury Address to receive protocol fees (immutable after init)
     */
    function initialize(
        address _shieldModule,
        address _transactModule,
        address _merkleModule,
        address _verifierModule,
        address _usdc,
        address _owner,
        address payable _treasury
    ) external;

    // ══════════════════════════════════════════════════════════════════════════
    // USER-FACING OPERATIONS
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Shield tokens into the privacy pool
     * @param _shieldRequests Array of shield requests
     * @param integrator Integrator address for fee split (address(0) for no integrator)
     */
    function shield(ShieldRequest[] calldata _shieldRequests, address integrator) external;

    /**
     * @notice Execute private transactions (transfers and/or unshields)
     * @param _transactions Array of transactions to process
     */
    function transact(Transaction[] calldata _transactions) external;

    // ══════════════════════════════════════════════════════════════════════════
    // ADMIN FUNCTIONS
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Add tokens to the shield blocklist (governance kill-switch). Cannot block USDC.
     * @param _tokens Token addresses to block
     */
    function addToBlocklist(address[] calldata _tokens) external;

    /**
     * @notice Remove tokens from the shield blocklist.
     * @param _tokens Token addresses to unblock
     */
    function removeFromBlocklist(address[] calldata _tokens) external;

    /**
     * @notice Set a verification key for a circuit configuration
     * @param nullifiers Number of nullifiers
     * @param commitments Number of commitments
     * @param key The verification key
     */
    function setVerificationKey(
        uint256 nullifiers,
        uint256 commitments,
        VerifyingKey calldata key
    ) external;

    /**
     * @notice Propose a new owner. Ownership moves only when `newOwner` calls `acceptOwnership`.
     * @dev Replaces any pending proposal; address(0) cancels it (issue #349).
     * @param newOwner Proposed owner
     */
    function transferOwnership(address newOwner) external;

    /**
     * @notice Accept a pending ownership proposal. Callable only by the proposed owner.
     */
    function acceptOwnership() external;

    /**
     * @notice Set the flat shield fee in basis points. Reverts while a fee module is wired (#155);
     *         the flat fee applies only without one (emergency mode for a broken fee module).
     * @param feeBps Fee in basis points (50 = 0.50%)
     */
    function setShieldFee(uint120 feeBps) external;


    /**
     * @notice Set the governance adapter registry that determines fee-exempt shield privilege.
     * @dev Set-once: callable only while unset and only with a non-zero address (issue #370).
     * @param _adapterRegistry Address of the AdapterRegistry contract
     */
    function setAdapterRegistry(address _adapterRegistry) external;

    /**
     * @notice Set the fee module address (ArmadaFeeModule proxy)
     * @param _feeModule Address of the fee module (or address(0) to use flat fee fallback)
     */
    function setFeeModule(address _feeModule) external;

    // Note: View functions (merkleRoot, treeNumber, nullifiers, rootHistory)
    // are implemented via public storage variables in PrivacyPoolStorage
}
