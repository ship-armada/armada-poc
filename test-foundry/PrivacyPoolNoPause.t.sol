// ABOUTME: Pins that the pool has no pause, emergency-pause or withdraw-only hook: armada-2's
// ABOUTME: wind-down affects only the treasury, never pool operation (#684).
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/privacy-pool/modules/ShieldModule.sol";
import "../contracts/privacy-pool/modules/TransactModule.sol";
import "../contracts/privacy-pool/modules/MerkleModule.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "./helpers/PoseidonLinker.sol";

/// @title PrivacyPool has no pause surface
contract PrivacyPoolNoPauseTest is Test, PoseidonLinker {
    PrivacyPool internal pool;

    function setUp() public {
        _linkRealPoseidon();
        pool = new PrivacyPool();
        pool.initialize(
            address(new ShieldModule()),
            address(new TransactModule()),
            address(new MerkleModule()),
            address(new VerifierModule()),
            address(0x05DC), // usdc
            address(this),   // owner
            payable(address(0xFEE))
        );
    }

    /// @notice WHY: a pause-controller pointer would let whoever controls it freeze shields or
    ///         exits (or force withdraw-only mode). The pool keeps operating through armada-2's
    ///         wind-down, so no setter or getter for such a pointer may exist, even for the owner.
    function test_pauseControllerSurfaceIsGone() public {
        (bool okSet,) = address(pool).call(abi.encodeWithSignature("setShieldPauseContract(address)", address(0xBEEF)));
        assertFalse(okSet, "setShieldPauseContract");
        (bool okGet,) = address(pool).call(abi.encodeWithSignature("shieldPauseContract()"));
        assertFalse(okGet, "shieldPauseContract()");
    }
}
