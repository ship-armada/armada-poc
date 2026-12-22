// ABOUTME: Pins the published launch pool interface (contracts/privacy-pool/api): the selectors the
// ABOUTME: Nitro adjudicator calls, the curve-independent views, and the BoundParams hashing rule.
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../contracts/privacy-pool/api/IArmadaPool.sol";
import "../contracts/privacy-pool/api/IArmadaGaslessShield.sol";

/// @title Launch pool interface parity (#680)
contract ArmadaPoolInterfaceTest is Test {
    /// @notice WHY: the adjudicator calls the pool through hard-coded selectors and requires empty
    ///         return data from the spend calls. These are the BLS12-381 selectors for PoolSol's struct
    ///         layout (9-field BoundParams, 6-field Transaction); N-1 regenerates the adjudicator
    ///         against them. A struct change here silently breaks every adjudicator call.
    function test_adjudicatorSelectors() public {
        assertEq(IArmadaPool.transact.selector, bytes4(0x6d5bf662), "transact");
        assertEq(IArmadaPool.transactOwned.selector, bytes4(0x620ee68a), "transactOwned");
        assertEq(IArmadaPool.preimageOf.selector, bytes4(0xaea84375), "preimageOf");
        assertEq(IArmadaPool.ownedNullifierOf.selector, bytes4(0x99962f02), "ownedNullifierOf");
    }

    /// @notice WHY: these views match PoolSol and the current pool, so readers (SDK sync, the
    ///         adjudicator's tooling, indexers) keep working across the BLS port.
    function test_curveIndependentViewSelectors() public {
        assertEq(IArmadaPool.leafPositionOf.selector, bytes4(0x9810f083), "leafPositionOf");
        assertEq(IArmadaPool.merkleRoot.selector, bytes4(0x2eb4a7ab), "merkleRoot");
        assertEq(IArmadaPool.treeNumber.selector, bytes4(0x66503315), "treeNumber");
        assertEq(IArmadaPool.nextLeafIndex.selector, bytes4(0x0be4f422), "nextLeafIndex");
        assertEq(IArmadaPool.rootHistory.selector, bytes4(0xc718dbda), "rootHistory");
        assertEq(IArmadaPool.nullifiers.selector, bytes4(0xf19ea903), "nullifiers");
        assertEq(IArmadaPool.cumulativeFeesCollected.selector, bytes4(0xb8358c11), "IFeeCollector");
    }

    /// @notice WHY: the proof binds keccak256(abi.encode(the 7 core BoundParams fields)) mod r, exactly
    ///         as today. `ownerField` and `publicOutputs` are NOT hashed (ownerField is its own public
    ///         input on the owned path; publicOutputs are checked against the commitments). If the
    ///         9-field struct were hashed instead, every circuit would reject every proof.
    function test_boundParamsCoreEncodingMatchesTheSevenFieldLayout() public {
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

    /// @notice WHY: the gasless intent must commit to integratorBps, or a relayer could raise the
    ///         integrator fee the user signed for.
    function test_gaslessIntentCoversIntegratorBps() public {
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
