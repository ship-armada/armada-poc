// ABOUTME: Pins that the pool has no pause, emergency-pause or withdraw-only hook: armada-2's
// ABOUTME: wind-down affects only the treasury, never pool operation (#684).
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/test/PrivacyPoolProofBypass.sol";
import "../contracts/privacy-pool/modules/ShieldModule.sol";
import "../contracts/privacy-pool/modules/TransactModule.sol";
import "../contracts/privacy-pool/modules/MerkleModule.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "../contracts/privacy-pool/types/PoseidonLibs.sol";
import "../contracts/governance/ShieldPauseController.sol";
import "../contracts/cctp/MockUSDCV2.sol";
import "./helpers/PoseidonLinker.sol";

/// @notice Minimal mock that satisfies IArmadaGovernorSC (securityCouncil() view)
contract NoPauseMockGovernorSC {
    address public securityCouncil;
    constructor(address _sc) { securityCouncil = _sc; }
}

/// @title PrivacyPool has no pause surface
/// @dev The pool is the test-only PrivacyPoolProofBypass with proof verification off, so transacts
///      need no proofs; everything else runs the production modules.
contract PrivacyPoolNoPauseTest is Test, PoseidonLinker {
    PrivacyPool internal pool;
    MockUSDCV2 internal usdc;
    ShieldPauseController internal pauseController;

    address internal shielder = address(0x5111E1D);
    address internal recipient = address(0xBEEF);
    address internal windDownContract = address(0xD0D0);
    uint256 internal nonce = 1;

    function setUp() public {
        _linkRealPoseidon();
        usdc = new MockUSDCV2("Mock USDC", "USDC");
        pool = new PrivacyPoolProofBypass();
        pool.initialize(
            address(new ShieldModule()),
            address(new TransactModule()),
            address(new MerkleModule()),
            address(new VerifierModule()),
            address(usdc),
            address(this),   // owner
            payable(address(0xFEE))
        );
        PrivacyPoolProofBypass(address(pool)).setSkipProofVerification(true);

        // Governance's controller, driven into the state the archived pool obeyed: wind-down
        // active, so shields paused and withdraw-only mode on.
        pauseController = new ShieldPauseController(address(new NoPauseMockGovernorSC(address(0x5C5C))), address(this));
        pauseController.setWindDownContract(windDownContract);
        vm.prank(windDownContract);
        pauseController.setWindDownActive();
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

    /// @notice WHY: the archived pool blocked shields and pure transfers once governance's wind-down
    ///         fired. With governance's controller in exactly that state, a shield, a pure private
    ///         transfer and an unshield must all still land, so a regression that makes pool
    ///         operation depend on governance state (or breaks transact for any other reason) fails
    ///         here, offline, without the Hardhat stack.
    function test_poolOperatesWhileWindDownIsActive() public {
        assertTrue(pauseController.shieldsPaused(), "controller reports shields paused");
        assertTrue(pauseController.withdrawOnlyMode(), "controller reports withdraw-only");

        _shield(1_000e6);

        // Pure private transfer: one nullifier into one commitment, no unshield.
        bytes32[] memory transferOut = new bytes32[](1);
        transferOut[0] = keccak256(abi.encode("transfer-out"));
        Transaction memory transfer = _transaction(transferOut, 1, UnshieldType.NONE);
        _transact(transfer);
        assertTrue(pool.nullifiers(transfer.boundParams.treeNumber, transfer.nullifiers[0]), "transfer nullifier spent");

        // Unshield to `recipient` (a local unshield pays address(npk)).
        CommitmentPreimage memory preimage = CommitmentPreimage({
            npk: bytes32(uint256(uint160(recipient))),
            token: TokenData({tokenType: TokenType.ERC20, tokenAddress: address(usdc), tokenSubID: 0}),
            value: 100e6
        });
        bytes32[] memory unshieldOut = new bytes32[](1);
        unshieldOut[0] = PoseidonT4.poseidon([
            preimage.npk,
            bytes32(uint256(uint160(address(usdc)))),
            bytes32(uint256(preimage.value))
        ]);
        Transaction memory unshield = _transaction(unshieldOut, 0, UnshieldType.NORMAL);
        unshield.unshieldPreimage = preimage;
        _transact(unshield);
        assertEq(usdc.balanceOf(recipient), 100e6, "unshield paid the recipient");
    }

    function _shield(uint256 amount) internal {
        usdc.mint(shielder, amount);
        ShieldRequest[] memory requests = new ShieldRequest[](1);
        requests[0] = ShieldRequest({
            preimage: CommitmentPreimage({
                npk: bytes32(uint256(keccak256(abi.encode("npk"))) % SNARK_SCALAR_FIELD),
                token: TokenData({tokenType: TokenType.ERC20, tokenAddress: address(usdc), tokenSubID: 0}),
                value: uint120(amount)
            }),
            ciphertext: ShieldCiphertext({encryptedBundle: [bytes32(0), bytes32(0), bytes32(0)], shieldKey: bytes32(0)})
        });
        uint256 before = usdc.balanceOf(address(pool));
        vm.startPrank(shielder);
        usdc.approve(address(pool), amount);
        pool.shield(requests, address(0));
        vm.stopPrank();
        assertGt(usdc.balanceOf(address(pool)), before, "shield landed");
    }

    function _transaction(
        bytes32[] memory commitments,
        uint256 ciphertextCount,
        UnshieldType unshieldType
    ) internal returns (Transaction memory txn) {
        bytes32[] memory nullifiers = new bytes32[](1);
        nullifiers[0] = keccak256(abi.encode("nullifier", nonce++));
        txn.merkleRoot = pool.merkleRoot();
        txn.nullifiers = nullifiers;
        txn.commitments = commitments;
        txn.boundParams.treeNumber = uint16(pool.treeNumber());
        txn.boundParams.unshield = unshieldType;
        txn.boundParams.chainID = uint64(block.chainid);
        txn.boundParams.commitmentCiphertext = new CommitmentCiphertext[](ciphertextCount);
    }

    function _transact(Transaction memory txn) internal {
        Transaction[] memory txns = new Transaction[](1);
        txns[0] = txn;
        pool.transact(txns);
    }
}
