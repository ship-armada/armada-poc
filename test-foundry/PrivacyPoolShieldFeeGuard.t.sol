// ABOUTME: The pool's flat shield fee is the only shield-fee mechanism: owner-settable, paid to the
// ABOUTME: treasury, and charged the same whether or not the shield names an integrator.
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/privacy-pool/modules/ShieldModule.sol";
import "../contracts/privacy-pool/modules/TransactModule.sol";
import "../contracts/privacy-pool/modules/MerkleModule.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "../contracts/cctp/MockUSDCV2.sol";
import "./helpers/PoseidonLinker.sol";

contract PrivacyPoolShieldFeeGuardTest is Test, PoseidonLinker {
    event ShieldFeeSet(uint120 feeBps);

    PrivacyPool internal pool;
    MockUSDCV2 internal usdc;

    address internal constant TREASURY = address(0xFEE);
    address internal constant INTEGRATOR = address(0x1E7);
    address internal shielder = address(0x5111E1D);

    function setUp() public {
        _linkRealPoseidon();
        usdc = new MockUSDCV2("Mock USDC", "USDC");
        usdc.addMinter(address(this));
        pool = new PrivacyPool();
        pool.initialize(
            address(new ShieldModule()),
            address(new TransactModule()),
            address(new MerkleModule()),
            address(new VerifierModule()),
            address(usdc),
            address(this),   // owner
            payable(TREASURY)
        );
    }

    function _shield(uint120 amount, address integrator) internal {
        usdc.mint(shielder, amount);
        ShieldRequest[] memory requests = new ShieldRequest[](1);
        requests[0] = ShieldRequest({
            preimage: CommitmentPreimage({
                npk: bytes32(uint256(1234)),
                token: TokenData({tokenType: TokenType.ERC20, tokenAddress: address(usdc), tokenSubID: 0}),
                value: amount
            }),
            ciphertext: ShieldCiphertext({encryptedBundle: [bytes32(0), bytes32(0), bytes32(0)], shieldKey: bytes32(0)})
        });
        vm.startPrank(shielder);
        usdc.approve(address(pool), amount);
        pool.shield(requests, integrator);
        vm.stopPrank();
    }

    /// @notice WHY: the flat fee is the live shield rate, so the owner must be able to set it
    ///         (this is how the deploy script configures the pool).
    function test_setShieldFeeWorks() public {
        pool.setShieldFee(50);
        assertEq(pool.shieldFee(), 50);
    }

    /// @notice WHY: the flat fee is what every shield pays, so a change must be announced on-chain
    ///         for monitors and indexers.
    function test_setShieldFeeEmitsEvent() public {
        vm.expectEmit(false, false, false, true, address(pool));
        emit ShieldFeeSet(75);
        pool.setShieldFee(75);
    }

    /// @notice WHY: the pool has one shield-fee mechanism. A fee-module pointer would let the owner
    ///         swap in arbitrary pricing code for every shield, so no setter or getter may exist.
    function test_feeModuleSurfaceIsGone() public {
        (bool okSet,) = address(pool).call(abi.encodeWithSignature("setFeeModule(address)", address(0xFEE0)));
        assertFalse(okSet, "setFeeModule");
        (bool okGet,) = address(pool).call(abi.encodeWithSignature("feeModule()"));
        assertFalse(okGet, "feeModule()");
    }

    /// @notice WHY: every shield pays the same fee. A fee-exempt caller list (the yield adapter's
    ///         registry) would let whoever controls that list shield for free, so the pool must
    ///         expose no registry pointer or setter. (The inert `privilegedShieldCallers` slot is
    ///         never read; its removal is tracked in #699.)
    function test_noFeeExemptCallerSurface() public {
        (bool okSet,) = address(pool).call(abi.encodeWithSignature("setAdapterRegistry(address)", address(0xADA)));
        assertFalse(okSet, "setAdapterRegistry");
        (bool okGet,) = address(pool).call(abi.encodeWithSignature("adapterRegistry()"));
        assertFalse(okGet, "adapterRegistry()");
    }

    /// @notice WHY: shields pay the flat fee to the treasury and the note carries the rest.
    function test_shieldPaysFlatFeeToTreasury() public {
        pool.setShieldFee(30);
        _shield(1_000e6, address(0));

        assertEq(usdc.balanceOf(TREASURY), 3e6, "flat 30 bps fee paid to treasury");
        assertEq(usdc.balanceOf(address(pool)), 997e6, "note value is the amount after the fee");
    }

    /// @notice WHY: until per-shield integrator fees exist (#683), naming an integrator must not
    ///         change what the shielder pays or route any of it to the integrator.
    function test_integratorArgumentChangesNothing() public {
        pool.setShieldFee(30);
        _shield(1_000e6, INTEGRATOR);

        assertEq(usdc.balanceOf(TREASURY), 3e6, "flat fee still paid to treasury");
        assertEq(usdc.balanceOf(INTEGRATOR), 0, "integrator receives nothing");
        assertEq(usdc.balanceOf(address(pool)), 997e6, "note value is the amount after the fee");
    }
}
