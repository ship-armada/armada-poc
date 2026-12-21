// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import "./storage/PrivacyPoolStorage.sol";
import "./interfaces/IPrivacyPool.sol";
import "./interfaces/IShieldModule.sol";
import "./interfaces/ITransactModule.sol";
import "./interfaces/IMerkleModule.sol";
import "./interfaces/IVerifierModule.sol";
import "./types/SnarkTypes.sol";

/**
 * @title PrivacyPool
 * @notice Main entry point for privacy pool operations
 * @dev Routes user calls to modules via delegatecall.
 *
 *      Architecture:
 *      - This contract holds all state (via PrivacyPoolStorage)
 *      - Modules contain logic and are called via delegatecall
 *
 *      Modules:
 *      - ShieldModule: Shields
 *      - TransactModule: Private transfers and unshields
 *      - MerkleModule: Merkle tree operations
 *      - VerifierModule: SNARK proof verification
 */
contract PrivacyPool is PrivacyPoolStorage, IPrivacyPool {
    using SafeERC20 for IERC20;

    /// @notice Maximum settable shield fee in basis points (10%), matching ArmadaFeeModule.MAX_BPS.
    /// @dev Bounds setShieldFee so a single mis-proposal cannot brick shields by consuming all deposited value.
    uint256 public constant MAX_SHIELD_FEE_BPS = 1000;

    /// @notice The address that deployed this contract; the only address permitted to call initialize().
    /// @dev initialize() runs in a separate tx after deployment and sets owner/treasury/modules. Gating it
    ///      to the deployer prevents a front-runner from initializing the pool with malicious params on a
    ///      public chain before the deployer's own init lands (issue #368).
    address private immutable deployer;

    constructor() {
        deployer = msg.sender;
    }

    /// @notice Reentrancy guard for the router's state-changing entry points.
    /// @dev Hardening (no known exploit today — nullifiers are marked before transfers, event indices
    ///      computed after, and the shield balance check self-reverts on a nested same-token shield);
    ///      guards against a malicious token's transfer hook re-entering a guarded entry, and future-
    ///      proofs against ordering changes (#369). 0-based so a fresh slot needs no init. Module
    ///      self-calls (e.g. IMerkleModule(address(this)).insertLeaves) are unguarded and don't trip it.
    modifier nonReentrant() {
        require(_reentrancyStatus == 0, "PrivacyPool: reentrant call");
        _reentrancyStatus = 1;
        _;
        _reentrancyStatus = 0;
    }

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
    ) external override {
        require(msg.sender == deployer, "PrivacyPool: Only deployer");
        require(!initialized, "PrivacyPool: Already initialized");
        require(_shieldModule != address(0), "PrivacyPool: zero shieldModule");
        require(_transactModule != address(0), "PrivacyPool: zero transactModule");
        require(_merkleModule != address(0), "PrivacyPool: zero merkleModule");
        require(_verifierModule != address(0), "PrivacyPool: zero verifierModule");
        require(_usdc != address(0), "PrivacyPool: zero usdc");
        require(_owner != address(0), "PrivacyPool: zero owner");
        require(_treasury != address(0), "PrivacyPool: zero treasury");

        // Set module addresses
        shieldModule = _shieldModule;
        transactModule = _transactModule;
        merkleModule = _merkleModule;
        verifierModule = _verifierModule;

        // Set the pool's core asset
        usdc = _usdc;

        // Set owner
        owner = _owner;

        // Set treasury (immutable after initialization)
        treasury = _treasury;

        // Initialize merkle tree via delegatecall
        _delegatecall(merkleModule, abi.encodeCall(IMerkleModule.initializeMerkle, ()));

        initialized = true;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // USER-FACING OPERATIONS
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Shield tokens into the privacy pool
     * @param _shieldRequests Array of shield requests
     * @param integrator Integrator address for fee split (address(0) for no integrator)
     */
    function shield(ShieldRequest[] calldata _shieldRequests, address integrator) external override nonReentrant {
        _delegatecall(shieldModule, abi.encodeCall(IShieldModule.shield, (_shieldRequests, integrator)));
    }

    /**
     * @notice Execute private transactions (transfers and/or unshields)
     * @param _transactions Array of transactions to process
     */
    function transact(Transaction[] calldata _transactions) external override nonReentrant {
        _delegatecall(transactModule, abi.encodeCall(ITransactModule.transact, (_transactions)));
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ADMIN FUNCTIONS
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Propose a new owner (step 1 of 2)
     * @dev Ownership does not move until `newOwner` calls `acceptOwnership`, so a mistyped address
     *      cannot lose the admin key. A new proposal replaces a pending one; address(0) cancels it.
     * @param newOwner Proposed owner
     */
    function transferOwnership(address newOwner) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    /**
     * @notice Accept a pending ownership proposal (step 2 of 2)
     */
    function acceptOwnership() external override {
        require(msg.sender == pendingOwner, "PrivacyPool: not pending owner");
        address previousOwner = owner;
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnershipTransferred(previousOwner, msg.sender);
    }

    /**
     * @notice Add tokens to the shield blocklist (governance kill-switch for a compromised/incompatible token).
     * @dev Blocked tokens cannot be SHIELDED, but existing notes
     *      remain transferable and UNSHIELDABLE so holders can always exit. Non-exhaustive by nature. Idempotent.
     *      USDC (the pool's core asset) can never be blocked, which bounds this owner power: it can never stop
     *      USDC deposits. (#369)
     * @param _tokens Token addresses to block
     */
    function addToBlocklist(address[] calldata _tokens) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        for (uint256 i = 0; i < _tokens.length; i++) {
            require(_tokens[i] != usdc, "PrivacyPool: cannot block USDC");
            if (!tokenBlocklist[_tokens[i]]) {
                tokenBlocklist[_tokens[i]] = true;
                emit AddToBlocklist(_tokens[i]);
            }
        }
    }

    /**
     * @notice Remove tokens from the shield blocklist. Idempotent.
     * @param _tokens Token addresses to unblock
     */
    function removeFromBlocklist(address[] calldata _tokens) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        for (uint256 i = 0; i < _tokens.length; i++) {
            if (tokenBlocklist[_tokens[i]]) {
                delete tokenBlocklist[_tokens[i]];
                emit RemoveFromBlocklist(_tokens[i]);
            }
        }
    }

    /**
     * @notice Set a verification key for a circuit configuration
     * @param _nullifiers Number of nullifiers
     * @param _commitments Number of commitments
     * @param _key The verification key
     */
    function setVerificationKey(
        uint256 _nullifiers,
        uint256 _commitments,
        VerifyingKey calldata _key
    ) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        _delegatecall(
            verifierModule,
            abi.encodeCall(IVerifierModule.setVerificationKey, (_nullifiers, _commitments, _key))
        );
    }

    /**
     * @notice Set the flat shield fee in basis points
     * @dev Only while no fee module is wired (#155): the flat fee applies only then, so setting it
     *      while a fee module is active would do nothing and leave `shieldFee()` disagreeing with
     *      the fee charged. Detaching the fee module (`setFeeModule(address(0))`) is the emergency
     *      mode for a broken fee module: shields then pay this flat fee, and it can be set again.
     * @param _feeBps Fee in basis points (50 = 0.50%)
     */
    function setShieldFee(uint120 _feeBps) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        require(feeModule == address(0), "PrivacyPool: use fee module");
        require(_feeBps <= MAX_SHIELD_FEE_BPS, "PrivacyPool: Fee too high");
        shieldFee = _feeBps;
        emit ShieldFeeSet(_feeBps);
    }

    /**
     * @notice Set the governance adapter registry that determines fee-exempt shield privilege.
     * @dev Set-once (issue #370): callable only while unset and only with a non-zero address. After the
     *      first successful call — done at deploy/link time — the owner has no path to grant or change
     *      shield privilege; trust flows solely from the timelock-governed registry. Shield-fee exemption
     *      is derived from IAdapterRegistry (authorized OR withdraw-only), replacing the retired owner-set
     *      privilegedShieldCallers flag.
     * @param _adapterRegistry Address of the AdapterRegistry contract
     */
    function setAdapterRegistry(address _adapterRegistry) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        require(adapterRegistry == address(0), "PrivacyPool: registry already set");
        require(_adapterRegistry != address(0), "PrivacyPool: zero registry");
        adapterRegistry = _adapterRegistry;
        emit AdapterRegistrySet(_adapterRegistry);
    }

    /**
     * @notice Set the shield pause controller contract
     * @param _shieldPauseContract Address of the ShieldPauseController
     */
    function setShieldPauseContract(address _shieldPauseContract) external {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        shieldPauseContract = _shieldPauseContract;
        emit ShieldPauseContractSet(_shieldPauseContract);
    }

    /**
     * @notice Set the fee module address (ArmadaFeeModule proxy)
     * @param _feeModule Address of the fee module (or address(0) to use flat fee fallback)
     */
    function setFeeModule(address _feeModule) external override {
        require(msg.sender == owner, "PrivacyPool: Only owner");
        feeModule = _feeModule;
        emit FeeModuleSet(_feeModule);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // VIEW FUNCTIONS (from IPrivacyPool)
    // ══════════════════════════════════════════════════════════════════════════

    // Note: merkleRoot, treeNumber, nullifiers, rootHistory
    // are already public in PrivacyPoolStorage and generate automatic getters

    /**
     * @notice Get a verification key for a specific circuit configuration
     * @param _nullifiers Number of nullifiers
     * @param _commitments Number of commitments
     * @return The verification key
     */
    function getVerificationKey(
        uint256 _nullifiers,
        uint256 _commitments
    ) external view returns (VerifyingKey memory) {
        return verificationKeys[_nullifiers][_commitments];
    }

    /**
     * @notice Verify a transaction's SNARK proof
     * @dev Called by TransactModule during delegatecall via staticcall to this router.
     *      Performs the verification directly using the stored verification keys. There is no
     *      bypass of any kind (#633). `virtual` only so the test-only PrivacyPoolProofBypass
     *      (contracts/test/) can override it; production deploys never use that contract.
     * @param _transaction The transaction to verify
     * @return True if proof is valid
     */
    function verify(Transaction calldata _transaction) public view virtual returns (bool) {
        uint256 nullifiersLength = _transaction.nullifiers.length;
        uint256 commitmentsLength = _transaction.commitments.length;

        // Retrieve verification key for this circuit configuration
        VerifyingKey memory verifyingKey = verificationKeys[nullifiersLength][commitmentsLength];

        // Check if verifying key is set (alpha1.x == 0 means not set)
        require(verifyingKey.alpha1.x != 0, "PrivacyPool: Verification key not set");

        // Construct public inputs array
        // Format: [merkleRoot, boundParamsHash, nullifiers..., commitments...]
        uint256[] memory inputs = new uint256[](2 + nullifiersLength + commitmentsLength);

        // Input 0: Merkle root
        inputs[0] = uint256(_transaction.merkleRoot);

        // Input 1: Hash of bound parameters
        inputs[1] = uint256(keccak256(abi.encode(_transaction.boundParams))) % SNARK_SCALAR_FIELD;

        // Inputs 2 to 2+nullifiersLength-1: Nullifiers
        for (uint256 i = 0; i < nullifiersLength; i++) {
            inputs[2 + i] = uint256(_transaction.nullifiers[i]);
        }

        // Remaining inputs: Commitments
        for (uint256 i = 0; i < commitmentsLength; i++) {
            inputs[2 + nullifiersLength + i] = uint256(_transaction.commitments[i]);
        }

        // Verify the SNARK proof
        return Snark.verify(verifyingKey, _transaction.proof, inputs);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // MERKLE MODULE PROXIED FUNCTIONS
    // ══════════════════════════════════════════════════════════════════════════

    // These functions are exposed so that other modules (ShieldModule, TransactModule)
    // can call them via address(this) during delegatecall execution.

    /**
     * @notice Get the tree number and starting index for new commitments
     * @dev Modules reach this via IMerkleModule(address(this)), so this router copy — not the
     *      MerkleModule delegatecall version — is what actually resolves. It must apply the same
     *      rollover as MerkleModule.insertLeaves/_newTree: when a batch would overflow the current
     *      tree, insertion rolls to (treeNumber + 1, 0). Omitting that branch makes the emitted
     *      Shield/Transact event report a stale position at a tree boundary, leaving those notes
     *      unlocatable for a spend proof.
     * @param _newCommitments Number of commitments about to be inserted
     * @return treeNum Tree number where commitments will be inserted
     * @return startIndex Starting leaf index within that tree
     */
    function getInsertionTreeNumberAndStartingIndex(
        uint256 _newCommitments
    ) external view returns (uint256 treeNum, uint256 startIndex) {
        if ((nextLeafIndex + _newCommitments) > (2 ** TREE_DEPTH)) {
            return (treeNumber + 1, 0);
        }
        return (treeNumber, nextLeafIndex);
    }

    /**
     * @notice Insert leaves into the merkle tree
     * @param _leafHashes Array of leaf hashes to insert
     */
    function insertLeaves(bytes32[] memory _leafHashes) external {
        require(msg.sender == address(this), "Only self");
        _delegatecall(merkleModule, abi.encodeCall(IMerkleModule.insertLeaves, (_leafHashes)));
    }

    // ══════════════════════════════════════════════════════════════════════════
    // INTERNAL HELPERS
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * @notice Execute a delegatecall to a module
     * @param module The module address to call
     * @param data The encoded function call
     * @return result The return data from the call
     */
    function _delegatecall(address module, bytes memory data) internal returns (bytes memory result) {
        require(module != address(0), "PrivacyPool: Module not set");

        bool success;
        (success, result) = module.delegatecall(data);

        if (!success) {
            // Bubble up the revert reason
            if (result.length > 0) {
                assembly {
                    revert(add(result, 32), mload(result))
                }
            } else {
                revert("PrivacyPool: Delegatecall failed");
            }
        }
    }
}
