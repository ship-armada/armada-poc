// SPDX-License-Identifier: MIT
// ABOUTME: Shield logic module for the privacy pool (ERC20 shields). Executes exclusively
// ABOUTME: via delegatecall from the PrivacyPool router, so all state lives in the
// ABOUTME: router's storage (see PrivacyPoolStorage).
pragma solidity ^0.8.17;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import "../storage/PrivacyPoolStorage.sol";
import "../interfaces/IShieldModule.sol";
import "../interfaces/IMerkleModule.sol";
import "../types/PoseidonLibs.sol";
import "../../governance/IShieldPauseController.sol";
import "../../governance/IArmadaGovernance.sol";
import "../../fees/IArmadaFeeModule.sol";

/// @title ShieldModule
/// @notice Entry-point logic for moving value into the pool's commitment tree
///         (behavior spec section 7).
/// @dev A user calls the router's `shield`, which delegatecalls here; tokens are pulled
///      from the caller and the notes are inserted as one leaf batch.
///      Fee selection is three-way (spec section 7.3): privileged callers pay nothing;
///      otherwise the configured `feeModule` prices the shield; with no fee module the
///      flat `shieldFee` basis-point rate applies (spec section 2.4, modeled in the
///      Lean fee reference).
contract ShieldModule is PrivacyPoolStorage, IShieldModule {
    using SafeERC20 for IERC20;

    /// @notice Denominator for basis-point fee rates (100% = 10000).
    uint120 private constant BASIS_POINTS = 10000;

    /// @notice Cap on a fee-module shield fee, in basis points of the shielded amount (15%: the
    ///         shipped fee module's worst case of a 10% Armada take plus a 5% integrator fee).
    ///         Bounds what a replaced or upgraded fee module can charge a shielder.
    uint256 private constant MAX_FEE_MODULE_SHIELD_FEE_BPS = 1500;

    /// @notice Shields one or more notes in a single atomic batch.
    /// @dev Emits `Shield` with the PRE-insertion tree position (rollover-aware, spec §5.5) before the
    ///      leaves are inserted, so wallets can scan logs in emission order. Any failed
    ///      check reverts the whole batch, including earlier token pulls.
    /// @param _shieldRequests Notes to shield, processed in order.
    /// @param integrator Integrator credited for the fee split (zero address for none).
    function shield(ShieldRequest[] calldata _shieldRequests, address integrator) external override onlyDelegatecall {
        _requireShieldsNotPaused();
        uint256 numRequests = _shieldRequests.length;
        require(numRequests > 0, "ShieldModule: No requests");

        // Prepare arrays for merkle insertion and events
        bytes32[] memory insertionLeaves = new bytes32[](numRequests);
        CommitmentPreimage[] memory commitments = new CommitmentPreimage[](numRequests);
        ShieldCiphertext[] memory shieldCiphertext = new ShieldCiphertext[](numRequests);
        uint256[] memory fees = new uint256[](numRequests);

        // Process each shield request
        for (uint256 i = 0; i < numRequests; i++) {
            // Validate the commitment preimage
            _validateCommitmentPreimage(_shieldRequests[i].preimage);

            // Pull tokens from the caller and derive the fee-adjusted note
            (commitments[i], fees[i]) = _transferTokenIn(_shieldRequests[i].preimage, integrator);

            // Hash commitment for merkle tree
            insertionLeaves[i] = _hashCommitment(commitments[i]);

            // Store ciphertext for event
            shieldCiphertext[i] = _shieldRequests[i].ciphertext;
        }

        // Read the insertion position before inserting (router view is pre-insertion)
        (uint256 insertionTreeNumber, uint256 insertionStartIndex) = IMerkleModule(address(this))
            .getInsertionTreeNumberAndStartingIndex(numRequests);

        // Announce the new notes for wallet sync
        emit Shield(insertionTreeNumber, insertionStartIndex, commitments, shieldCiphertext, fees);

        // Append the leaves to the tree via the router's self-call gate
        IMerkleModule(address(this)).insertLeaves(insertionLeaves);

        // Record the liveness marker for wallet sync
        lastEventBlock = block.number;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // INTERNAL HELPERS
    // ══════════════════════════════════════════════════════════════════════════

    /// @notice Validates a fee module's shield-fee split before any tokens move.
    /// @dev The pool deducts `totalFee` from the note but pays `armadaTake` and `integratorFee`
    ///      separately, so an inconsistent split would pay
    ///      out other users' funds or charge fee that nobody receives. Requires the parts to sum to
    ///      the total, an integrator to exist for any integrator fee, and the total to be within
    ///      MAX_FEE_MODULE_SHIELD_FEE_BPS of `amount`.
    function _requireValidFeeSplit(
        uint256 amount,
        address integrator,
        uint256 armadaTake,
        uint256 integratorFee,
        uint256 totalFee
    ) internal pure {
        require(armadaTake + integratorFee == totalFee, "ShieldModule: inconsistent fee split");
        require(integratorFee == 0 || integrator != address(0), "ShieldModule: integrator fee without integrator");
        require(
            totalFee * BASIS_POINTS <= amount * MAX_FEE_MODULE_SHIELD_FEE_BPS,
            "ShieldModule: fee module fee too high"
        );
    }

    /// @notice True if `caller` is a trusted yield adapter per the governance registry.
    /// @dev Fee-exempt shield path (issue #370). The gate is `authorized OR withdraw-only`, mirroring the
    ///      yield adapter's own guard, so an adapter's wind-down exit re-shields stay fee-exempt
    ///      until it is fully deauthorized (at which point the adapter blocks itself, so there is
    ///      no dangling privilege). When adapterRegistry is unset, no caller is privileged. The
    ///      `||` short-circuits, so the common authorized case costs a single STATICCALL.
    function _isPrivilegedShieldCaller(address caller) internal view returns (bool) {
        address reg = adapterRegistry;
        if (reg == address(0)) return false;
        return IAdapterRegistry(reg).authorizedAdapters(caller)
            || IAdapterRegistry(reg).withdrawOnlyAdapters(caller);
    }

    /// @notice Enforces the per-note shield constraints (spec section 7.1 step a).
    /// @dev Check order is pinned: positive value, blocklist, field-element npk, then the
    ///      (currently unreachable) ERC721 value check.
    /// @param _note The commitment preimage to validate.
    function _validateCommitmentPreimage(CommitmentPreimage calldata _note) internal view {
        require(_note.value > 0, "ShieldModule: Invalid value");
        require(!tokenBlocklist[_note.token.tokenAddress], "ShieldModule: Token blocked");
        require(uint256(_note.npk) < SNARK_SCALAR_FIELD, "ShieldModule: Invalid npk");

        // ERC721 notes must carry a value of exactly 1
        if (_note.token.tokenType == TokenType.ERC721) {
            require(_note.value == 1, "ShieldModule: Invalid NFT value");
        }
    }

    /// @notice Pulls the tokens for a shield and applies the fee (spec section 7.3).
    /// @dev Every pull into the pool's own balance is balance-delta checked, which rejects
    ///      fee-on-transfer and rebasing tokens; the fee legs to treasury/integrator are
    ///      not delta-checked. Selects one of three branches, in order: privileged caller
    ///      (no fee), configured fee module (split fee), flat basis-point fallback.
    /// @param _note The commitment preimage as requested (gross value).
    /// @param integrator Integrator credited for the fee split (zero address for none).
    /// @return adjustedNote The note with its value reduced by the fee taken.
    /// @return fee The total fee charged.
    function _transferTokenIn(
        CommitmentPreimage calldata _note,
        address integrator
    ) internal returns (CommitmentPreimage memory adjustedNote, uint256 fee) {
        require(_note.token.tokenType == TokenType.ERC20, "ShieldModule: Only ERC20 supported");

        IERC20 token = IERC20(_note.token.tokenAddress);

        if (_isPrivilegedShieldCaller(msg.sender)) {
            // Privileged callers (e.g. the yield adapter) bypass all fees
            adjustedNote = CommitmentPreimage({
                npk: _note.npk,
                token: _note.token,
                value: _note.value
            });
            fee = 0;

            // Pull the full amount into the pool
            uint256 balanceBefore = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), _note.value);
            uint256 balanceAfter = token.balanceOf(address(this));
            require(balanceAfter - balanceBefore == _note.value, "ShieldModule: Transfer failed");
        } else if (feeModule != address(0)) {
            // Fee module path: centralized fee calculation with integrator support
            uint256 amount = uint256(_note.value);
            (uint256 armadaTake, uint256 integratorFee, uint256 totalFee) =
                IArmadaFeeModule(feeModule).calculateShieldFee(integrator, amount);
            _requireValidFeeSplit(amount, integrator, armadaTake, integratorFee, totalFee);

            uint120 base = uint120(amount - totalFee);
            adjustedNote = CommitmentPreimage({
                npk: _note.npk,
                token: _note.token,
                value: base
            });
            fee = totalFee;

            // Pull the net amount into the pool
            uint256 balanceBefore = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), base);
            uint256 balanceAfter = token.balanceOf(address(this));
            require(balanceAfter - balanceBefore == base, "ShieldModule: Transfer failed");

            // Pull the protocol share to the treasury
            if (armadaTake > 0 && treasury != address(0)) {
                token.safeTransferFrom(msg.sender, treasury, armadaTake);
            }

            // Pull the integrator share directly to the integrator
            if (integratorFee > 0 && integrator != address(0)) {
                token.safeTransferFrom(msg.sender, integrator, integratorFee);
            }

            // Record the fee in the fee module
            IArmadaFeeModule(feeModule).recordShieldFee(
                _note.token.tokenAddress,
                integrator,
                amount,
                armadaTake,
                integratorFee
            );
        } else {
            // Flat fee fallback path (used when feeModule == address(0))
            (uint120 base, uint120 feeAmount) = _getFee(_note.value, true, shieldFee);
            adjustedNote = CommitmentPreimage({
                npk: _note.npk,
                token: _note.token,
                value: base
            });
            fee = feeAmount;

            // Pull the net amount into the pool
            uint256 balanceBefore = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), base);
            uint256 balanceAfter = token.balanceOf(address(this));
            require(balanceAfter - balanceBefore == base, "ShieldModule: Transfer failed");

            // Pull the fee to the treasury
            if (feeAmount > 0 && treasury != address(0)) {
                token.safeTransferFrom(msg.sender, treasury, feeAmount);
            }
        }
    }

    /// @notice Splits an amount into base and fee at a basis-point rate (spec section 2.4).
    /// @dev The inclusive path (`fee = amount * feeBP / BASIS_POINTS`, floor division) is
    ///      the only live path; its rounding behavior is pinned by the Lean fee model
    ///      (conservation `base + fee = amount`, zero fee on small amounts). The exclusive
    ///      path is unreachable dead code retained for parity (spec OQ-5).
    /// @param _amount The gross amount.
    /// @param _isInclusive Whether the fee is carved out of `_amount` (true) or added on top (false).
    /// @param _feeBP Fee rate in basis points.
    /// @return base The amount net of the fee.
    /// @return fee The fee amount.
    function _getFee(
        uint136 _amount,
        bool _isInclusive,
        uint120 _feeBP
    ) internal pure returns (uint120 base, uint120 fee) {
        if (_feeBP == 0) {
            return (uint120(_amount), 0);
        }

        if (_isInclusive) {
            // Fee is included in amount
            base = uint120(_amount - (_amount * _feeBP) / BASIS_POINTS);
            fee = uint120(_amount) - base;
        } else {
            // Fee is on top of amount
            base = uint120(_amount);
            fee = uint120((BASIS_POINTS * _amount) / (BASIS_POINTS - _feeBP) - _amount);
        }
    }

    /// @notice Computes the commitment leaf hash (spec section 2.2).
    /// @param _note The commitment preimage.
    /// @return Poseidon digest of (npk, tokenID, value).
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
    /// @param _tokenData The token data.
    /// @return The token ID as a bytes32 field element.
    function _getTokenID(TokenData memory _tokenData) internal pure returns (bytes32) {
        if (_tokenData.tokenType == TokenType.ERC20) {
            return bytes32(uint256(uint160(_tokenData.tokenAddress)));
        }
        return bytes32(uint256(keccak256(abi.encode(_tokenData))) % SNARK_SCALAR_FIELD);
    }

    /// @notice Reverts if shields are currently paused. No-op if no pause contract is set.
    function _requireShieldsNotPaused() internal view {
        if (shieldPauseContract != address(0)) {
            require(
                !IShieldPauseController(shieldPauseContract).shieldsPaused(),
                "ShieldModule: shields paused"
            );
        }
    }
}
