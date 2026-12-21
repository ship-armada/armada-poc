// ABOUTME: Pins the single-chain pool surface: no CCTP setters, handlers, or storage getters remain.
// ABOUTME: Guards against cross-chain entry points re-appearing after the launch scope cut (#681).
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/privacy-pool/modules/ShieldModule.sol";
import "../contracts/privacy-pool/modules/TransactModule.sol";
import "../contracts/privacy-pool/modules/MerkleModule.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "./helpers/PoseidonLinker.sol";

/// @title PrivacyPool single-chain surface
contract PrivacyPoolSingleChainTest is Test, PoseidonLinker {
    PrivacyPool internal pool;
    address internal constant USDC = address(0x05DC);
    address payable internal constant TREASURY = payable(address(0xFEE));

    function setUp() public {
        _linkRealPoseidon();
        pool = new PrivacyPool();
        pool.initialize(
            address(new ShieldModule()),
            address(new TransactModule()),
            address(new MerkleModule()),
            address(new VerifierModule()),
            USDC,
            address(this), // owner
            TREASURY
        );
    }

    /// @dev Calls `data` on the pool as the owner and returns whether it succeeded.
    function _ownerCall(bytes memory data) internal returns (bool ok) {
        (ok,) = address(pool).call(data);
    }

    /// @notice WHY: the launch pool is single-chain. Cross-chain configuration setters were
    ///         owner powers that could redirect exits or mint unbacked notes (#641); none may
    ///         exist, even for the owner.
    function test_crossChainSettersAreGone() public {
        assertFalse(_ownerCall(abi.encodeWithSignature("setRemotePool(uint32,bytes32)", uint32(6), bytes32(uint256(1)))), "setRemotePool");
        assertFalse(_ownerCall(abi.encodeWithSignature("setRemoteHookRouter(uint32,bytes32)", uint32(6), bytes32(uint256(1)))), "setRemoteHookRouter");
        assertFalse(_ownerCall(abi.encodeWithSignature("setHookRouter(address)", address(0xBEEF))), "setHookRouter");
        assertFalse(_ownerCall(abi.encodeWithSignature("setDefaultFinalityThreshold(uint32)", uint32(1000))), "setDefaultFinalityThreshold");
    }

    /// @notice WHY: CCTP message handlers were the shield-in path from client chains. With no
    ///         client chains, any caller reaching them would be an unexpected mint path.
    function test_cctpMessageHandlersAreGone() public {
        bytes memory body = hex"00";
        assertFalse(_ownerCall(abi.encodeWithSignature("handleReceiveFinalizedMessage(uint32,bytes32,uint32,bytes)", uint32(6), bytes32(0), uint32(2000), body)), "finalized handler");
        assertFalse(_ownerCall(abi.encodeWithSignature("handleReceiveUnfinalizedMessage(uint32,bytes32,uint32,bytes)", uint32(6), bytes32(0), uint32(1000), body)), "unfinalized handler");
    }

    /// @notice WHY: the CCTP storage (messenger, transmitter, domain, remote pools, hook
    ///         routers, finality threshold) is removed rather than left as dead slots, so the
    ///         public getters must be gone too.
    function test_cctpStorageGettersAreGone() public {
        assertFalse(_ownerCall(abi.encodeWithSignature("tokenMessenger()")), "tokenMessenger");
        assertFalse(_ownerCall(abi.encodeWithSignature("messageTransmitter()")), "messageTransmitter");
        assertFalse(_ownerCall(abi.encodeWithSignature("localDomain()")), "localDomain");
        assertFalse(_ownerCall(abi.encodeWithSignature("hookRouter()")), "hookRouter");
        assertFalse(_ownerCall(abi.encodeWithSignature("remotePools(uint32)", uint32(6))), "remotePools");
        assertFalse(_ownerCall(abi.encodeWithSignature("remoteHookRouters(uint32)", uint32(6))), "remoteHookRouters");
        assertFalse(_ownerCall(abi.encodeWithSignature("defaultFinalityThreshold()")), "defaultFinalityThreshold");
    }

    /// @notice WHY: USDC is still the pool's core asset (revenue counting, blocklist guard), so
    ///         initialize keeps it while dropping the CCTP arguments.
    function test_initializeKeepsUsdcOwnerAndTreasury() public view {
        assertEq(pool.usdc(), USDC, "usdc");
        assertEq(pool.owner(), address(this), "owner");
        assertEq(pool.treasury(), TREASURY, "treasury");
    }
}
