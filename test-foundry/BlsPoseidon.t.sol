// ABOUTME: Checks the deployed BLS12-381 Poseidon libraries and the pool's Merkle constants against the
// ABOUTME: armada-circuits known-answer vectors (bls/vectors/bls-vectors.json), so on-chain hashing matches the circuits.
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/types/PoseidonLibs.sol";
import "../contracts/privacy-pool/types/PoolTypes.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/privacy-pool/modules/ShieldModule.sol";
import "../contracts/privacy-pool/modules/TransactModule.sol";
import "../contracts/privacy-pool/modules/MerkleModule.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "../contracts/cctp/MockUSDCV2.sol";
import "../contracts/cctp/MockCCTPV2.sol";
import "./helpers/PoseidonLinker.sol";

contract BlsPoseidonTest is Test, PoseidonLinker {
    // Values from armada-circuits bls/vectors/bls-vectors.json (feature/bls12-381 @ a4dfaf1).
    uint256 internal constant POSEIDON_1_2 = 18456658763349757341014058622209659766100673761449600566550821987295786346378;
    uint256 internal constant POSEIDON_1_2_3 = 41091099622722973056082071867846799679887891223501702244297781245659866568853;
    uint256 internal constant ZERO_VALUE_BLS = 15280111851394372073240240426903849489493855120220951262838204562975454109694;
    uint256 internal constant EMPTY_ROOT_BLS = 27662565091611032673427414729247404214396337045321667972233349889869667116675;

    function setUp() public {
        _linkRealPoseidon();
    }

    /// @dev WHY: commitments and Merkle nodes are hashed on-chain by these libraries and inside the
    ///      circuit by the BLS12-381 template; if the two disagree, every shield produces a leaf no
    ///      proof can open. The vectors pin both to the same reference.
    function test_poseidonT3MatchesReferenceVector() public {
        assertEq(uint256(PoseidonT3.poseidon([bytes32(uint256(1)), bytes32(uint256(2))])), POSEIDON_1_2);
    }

    /// @dev WHY: as above for the three-input hash used for commitments.
    function test_poseidonT4MatchesReferenceVector() public {
        assertEq(
            uint256(PoseidonT4.poseidon([bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3))])),
            POSEIDON_1_2_3
        );
    }

    /// @dev WHY: ZERO_VALUE and the empty-tree root anchor every Merkle proof against a fresh tree;
    ///      they must be the BLS12-381 values the circuits and SDK compute.
    function test_zeroValueAndEmptyRootMatchReference() public {
        MockUSDCV2 usdc = new MockUSDCV2("Mock USDC", "USDC");
        MockMessageTransmitterV2 transmitter = new MockMessageTransmitterV2(0, address(this));
        MockTokenMessengerV2 messenger = new MockTokenMessengerV2(address(transmitter), address(usdc), 0);
        PrivacyPool pool = new PrivacyPool();
        pool.initialize(
            address(new ShieldModule()),
            address(new TransactModule()),
            address(new MerkleModule()),
            address(new VerifierModule()),
            address(messenger),
            address(transmitter),
            address(usdc),
            0,
            address(this),
            payable(address(0xFEE))
        );
        assertEq(uint256(pool.ZERO_VALUE()), ZERO_VALUE_BLS, "ZERO_VALUE");
        assertEq(uint256(pool.merkleRoot()), EMPTY_ROOT_BLS, "empty-tree root");
    }

    /// @dev WHY: the libraries reduce mod r internally, but SNARK_SCALAR_FIELD must be the BLS12-381
    ///      order so the pool's range checks match the circuit field.
    function test_snarkScalarFieldIsBls12381() public {
        assertEq(SNARK_SCALAR_FIELD, 52435875175126190479447740508185965837690552500527637822603658699938581184513);
    }
}
