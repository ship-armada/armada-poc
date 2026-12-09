// SPDX-License-Identifier: MIT
// ABOUTME: Groth16 proof verification over BLS12-381 using the EIP-2537 precompiles (G1ADD, G1MSM, PAIRING_CHECK).
// ABOUTME: Points are stored in EIP-2537 layout, so abi.encode of the key and proof elements is the precompile input.
pragma solidity ^0.8.17;

import { G1Point, VerifyingKey, SnarkProof, SNARK_SCALAR_FIELD } from "./PoolTypes.sol";

/// @title Snark
/// @notice Groth16 verifier for the privacy pool circuits. The verifying key is passed
///         in dynamically (one key per circuit shape), so a single implementation serves
///         every registered (nullifiers, commitments) configuration.
/// @dev The precompiles check that every G1/G2 input of G1MSM and PAIRING_CHECK is on the
///      curve and in the prime-order subgroup, and reject non-canonical encodings. A failing
///      precompile call consumes all gas forwarded to it, so each call forwards only its
///      EIP-2537 price (an upper bound for G1MSM, whose per-point discount is <= 1).
library Snark {
    address private constant G1ADD = address(0x0b);
    address private constant G1MSM = address(0x0c);
    address private constant PAIRING_CHECK = address(0x0f);

    uint256 private constant G1ADD_GAS = 375;
    uint256 private constant G1MSM_GAS_PER_POINT = 12000;
    uint256 private constant PAIRING_GAS_BASE = 37700;
    uint256 private constant PAIRING_GAS_PER_PAIR = 32600;

    /// @notice Verify a Groth16 proof against a verifying key and public inputs.
    /// @dev Computes vkX = ic[0] + sum(inputs[i] * ic[i+1]) with one G1MSM and one G1ADD, then
    ///      checks e(A, B) * e(alpha1, -beta2) * e(vkX, -gamma2) * e(C, -delta2) == 1.
    /// @param verifyingKey The key registered for the circuit shape being proven
    /// @param proof The Groth16 proof
    /// @param inputs The public inputs; each must be a canonical scalar-field element
    /// @return True iff the pairing equation holds
    function verify(
        VerifyingKey memory verifyingKey,
        SnarkProof memory proof,
        uint256[] memory inputs
    ) internal view returns (bool) {
        uint256 n = inputs.length;
        require(n > 0, "Snark: No public inputs");
        require(verifyingKey.ic.length == n + 1, "Snark: IC length does not match input count");

        // G1MSM input: n pairs of (G1 point, 128 bytes) || (scalar, 32 bytes). The precompile does
        // not reduce scalars, so canonical inputs are enforced here (otherwise x and x + r alias).
        bytes memory msmInput = new bytes(n * 160);
        for (uint256 i = 0; i < n; i++) {
            require(inputs[i] < SNARK_SCALAR_FIELD, "Snark: Input > SNARK_SCALAR_FIELD");
            _writeWords(msmInput, i * 160, abi.encode(verifyingKey.ic[i + 1], inputs[i]));
        }
        bytes memory weighted = _call(G1MSM, n * G1MSM_GAS_PER_POINT, msmInput, 128, "Snark: G1MSM failed");
        bytes memory vkX = _call(
            G1ADD,
            G1ADD_GAS,
            abi.encodePacked(abi.encode(verifyingKey.ic[0]), weighted),
            128,
            "Snark: G1ADD failed"
        );

        bytes memory pairingInput = abi.encodePacked(
            abi.encode(proof.a, proof.b),
            abi.encode(verifyingKey.alpha1, verifyingKey.beta2Neg),
            vkX,
            abi.encode(verifyingKey.gamma2Neg),
            abi.encode(proof.c, verifyingKey.delta2Neg)
        );
        bytes memory out = _call(
            PAIRING_CHECK,
            PAIRING_GAS_BASE + 4 * PAIRING_GAS_PER_PAIR,
            pairingInput,
            32,
            "Snark: pairing precompile failed"
        );
        return abi.decode(out, (uint256)) == 1;
    }

    /// @dev staticcall a precompile with a fixed gas budget and require the expected output length.
    function _call(
        address precompile,
        uint256 gasBudget,
        bytes memory input,
        uint256 outLength,
        string memory err
    ) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall{ gas: gasBudget }(input);
        require(ok && out.length == outLength, err);
    }

    /// @dev Copy src (a multiple of 32 bytes) into dst at byte offset `offset`, word by word.
    function _writeWords(bytes memory dst, uint256 offset, bytes memory src) private pure {
        assembly {
            let n := mload(src)
            let s := add(src, 32)
            let d := add(add(dst, 32), offset)
            for { let j := 0 } lt(j, n) { j := add(j, 32) } {
                mstore(add(d, j), mload(add(s, j)))
            }
        }
    }
}
