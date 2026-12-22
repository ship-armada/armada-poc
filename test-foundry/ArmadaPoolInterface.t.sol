// ABOUTME: Pins the published launch pool interface (contracts/privacy-pool/api): the selectors the
// ABOUTME: Nitro adjudicator calls, the curve-independent views, and the BoundParams hashing rule.
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/api/IArmadaPool.sol";
import "../contracts/privacy-pool/api/IArmadaGaslessShield.sol";
import "../contracts/privacy-pool/PrivacyPool.sol";
import "../contracts/privacy-pool/modules/VerifierModule.sol";
import "../contracts/governance/IFeeCollector.sol";

/// @title Launch pool interface parity (#680)
contract ArmadaPoolInterfaceTest is Test {
    /// @dev Never deployed: only its getters' selectors are read (public state variables have no
    ///      selector on the contract type, only on an instance).
    PrivacyPool internal currentPool;

    /// @notice WHY: the adjudicator calls the pool through hard-coded selectors and requires empty
    ///         return data from the spend calls. These are the BLS12-381 selectors for PoolSol's struct
    ///         layout (9-field BoundParams, 6-field Transaction); N-1 regenerates the adjudicator
    ///         against them. A struct change here silently breaks every adjudicator call.
    function test_adjudicatorSelectors() public pure {
        assertEq(IArmadaPool.transact.selector, bytes4(0x6d5bf662), "transact");
        assertEq(IArmadaPool.transactOwned.selector, bytes4(0x620ee68a), "transactOwned");
        assertEq(IArmadaPool.preimageOf.selector, bytes4(0xaea84375), "preimageOf");
        assertEq(IArmadaPool.ownedNullifierOf.selector, bytes4(0x99962f02), "ownedNullifierOf");
    }

    /// @notice WHY: these views match PoolSol and the current pool, so readers (SDK sync, the
    ///         adjudicator's tooling, indexers) keep working across the BLS port. Each is pinned to the
    ///         current contract's own selector, so a drift on either side fails here.
    function test_curveIndependentViewSelectors() public view {
        // Not on the current pool: PoolSol's value.
        assertEq(IArmadaPool.leafPositionOf.selector, bytes4(0x9810f083), "leafPositionOf");
        assertEq(IArmadaPool.merkleRoot.selector, currentPool.merkleRoot.selector, "merkleRoot");
        assertEq(IArmadaPool.treeNumber.selector, currentPool.treeNumber.selector, "treeNumber");
        assertEq(IArmadaPool.nextLeafIndex.selector, currentPool.nextLeafIndex.selector, "nextLeafIndex");
        assertEq(IArmadaPool.rootHistory.selector, currentPool.rootHistory.selector, "rootHistory");
        assertEq(IArmadaPool.nullifiers.selector, currentPool.nullifiers.selector, "nullifiers");
        assertEq(
            IArmadaPool.cumulativeFeesCollected.selector,
            IFeeCollector.cumulativeFeesCollected.selector,
            "IFeeCollector"
        );
    }

    /// @notice WHY: `hashBoundParams` takes the 7-field core, whose ABI types are the current
    ///         BoundParams', so it keeps the current VerifierModule's selector. Consumers check their
    ///         hashing against it, and its presence publishes BoundParamsCore in the ABI.
    function test_hashBoundParamsKeepsTheCurrentSelector() public pure {
        assertEq(IArmadaPool.hashBoundParams.selector, IVerifierModule.hashBoundParams.selector, "hashBoundParams");
    }

    /// @notice WHY: the proof binds keccak256(abi.encode(the 7 core BoundParams fields)) mod r, exactly
    ///         as today. `ownerField` and `publicOutputs` are NOT hashed (ownerField is its own public
    ///         input on the owned path; publicOutputs are checked against the commitments). If the
    ///         9-field struct were hashed instead, every circuit would reject every proof.
    function test_boundParamsCoreEncodingMatchesTheSevenFieldLayout() public pure {
        IArmadaPoolTypes.CommitmentCiphertext[] memory ct = new IArmadaPoolTypes.CommitmentCiphertext[](1);
        ct[0].ciphertext[0] = bytes32(uint256(7));
        ct[0].memo = hex"abcd";
        IArmadaPoolTypes.BoundParamsCore memory core = IArmadaPoolTypes.BoundParamsCore({
            treeNumber: 3, minGasPrice: 9, unshield: IArmadaPoolTypes.UnshieldType.NORMAL, chainID: 1,
            adaptContract: address(0xADA), adaptParams: bytes32(uint256(42)), commitmentCiphertext: ct
        });
        bytes memory expected = abi.encode(
            uint16(3), uint72(9), uint8(1), uint64(1), address(0xADA), bytes32(uint256(42)), ct
        );
        // abi.encode of a struct with a dynamic member is offset-prefixed; the tuple encoding of the
        // same fields is identical once that leading offset word is dropped.
        bytes memory encoded = abi.encode(core);
        assertEq(keccak256(_dropFirstWord(encoded)), keccak256(expected), "core fields encode as the 7-field tuple");
    }

    /// @notice WHY: the "circuits unchanged" claim. BoundParamsCore must encode byte-for-byte as the
    ///         current pool's BoundParams, and the current VerifierModule hashes exactly that encoding
    ///         (reduced mod BN254 r today; the launch pool reduces the same keccak mod BLS12-381 r).
    function test_boundParamsCoreMatchesTheCurrentPoolEncoding() public {
        IArmadaPoolTypes.CommitmentCiphertext[] memory coreCt = new IArmadaPoolTypes.CommitmentCiphertext[](2);
        CommitmentCiphertext[] memory currentCt = new CommitmentCiphertext[](2);
        for (uint256 i = 0; i < 2; i++) {
            for (uint256 j = 0; j < 4; j++) {
                coreCt[i].ciphertext[j] = currentCt[i].ciphertext[j] = keccak256(abi.encode(i, j));
            }
            coreCt[i].blindedSenderViewingKey = currentCt[i].blindedSenderViewingKey = bytes32(i + 11);
            coreCt[i].blindedReceiverViewingKey = currentCt[i].blindedReceiverViewingKey = bytes32(i + 22);
            coreCt[i].annotationData = currentCt[i].annotationData = abi.encodePacked("annotation", i);
            coreCt[i].memo = currentCt[i].memo = abi.encodePacked("memo", i);
        }
        IArmadaPoolTypes.BoundParamsCore memory core = IArmadaPoolTypes.BoundParamsCore({
            treeNumber: 5, minGasPrice: 1e9, unshield: IArmadaPoolTypes.UnshieldType.REDIRECT, chainID: 11155111,
            adaptContract: address(0xADA), adaptParams: bytes32(uint256(42)), commitmentCiphertext: coreCt
        });
        BoundParams memory current = BoundParams({
            treeNumber: 5, minGasPrice: 1e9, unshield: UnshieldType.REDIRECT, chainID: 11155111,
            adaptContract: address(0xADA), adaptParams: bytes32(uint256(42)), commitmentCiphertext: currentCt
        });

        assertEq(abi.encode(core), abi.encode(current), "BoundParamsCore encodes as the current BoundParams");
        assertEq(
            new VerifierModule().hashBoundParams(current),
            uint256(keccak256(abi.encode(core))) % SNARK_SCALAR_FIELD,
            "the current pool hashes exactly this encoding"
        );
    }

    /// @notice WHY: the gasless intent must commit to integratorBps, or a relayer could raise the
    ///         integrator fee the user signed for.
    function test_gaslessIntentCoversIntegratorBps() public pure {
        assertEq(
            keccak256(
                "ShieldIntent(address user,bytes32 requestsHash,address integrator,uint16 integratorBps,uint256 deadline,uint256 nonce)"
            ),
            _intentTypehash(),
            "typehash"
        );
    }

    function _intentTypehash() internal pure returns (bytes32) {
        return keccak256(bytes(ArmadaGaslessShieldIntent.SHIELD_INTENT_TYPE));
    }

    function _dropFirstWord(bytes memory b) internal pure returns (bytes memory out) {
        out = new bytes(b.length - 32);
        for (uint256 i = 0; i < out.length; i++) out[i] = b[i + 32];
    }
}
