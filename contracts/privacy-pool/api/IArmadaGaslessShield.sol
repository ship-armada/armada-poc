// SPDX-License-Identifier: MIT
// ABOUTME: Published interface of the launch gasless-shield wrapper (#680): the EIP-712 ShieldIntent
// ABOUTME: a user signs (now covering integratorBps) and the permit-based gaslessShield entry point.
pragma solidity ^0.8.17;

import "./ArmadaPoolTypes.sol";

/// @title ArmadaGaslessShieldIntent
/// @notice The EIP-712 type the user signs, as a string, so off-chain signers and the contract agree.
/// @dev Domain: name "ArmadaGaslessShield", version "1", the chain id, and the wrapper address.
///      `requestsHash = keccak256(abi.encode(shieldRequests))`.
library ArmadaGaslessShieldIntent {
    string internal constant SHIELD_INTENT_TYPE =
        "ShieldIntent(address user,bytes32 requestsHash,address integrator,uint16 integratorBps,uint256 deadline,uint256 nonce)";
}

/// @title IArmadaGaslessShield
/// @notice Permissionless permit-based shield for users holding only USDC. Any relayer may submit;
///         the relayer is paid through a fee note inside `shieldRequests`, bound by the intent.
/// @dev Target surface: the current `GaslessShieldWrapper` signs the intent without `integratorBps`
///      until K-4 lands. The wrapper pulls the notes' total plus the integrator fees with one permit.
interface IArmadaGaslessShield is IArmadaPoolTypes {
    /// @notice Scalar params, grouped to keep the entry point's stack shallow.
    struct ShieldIntentParams {
        address user; // permit signer, intent signer and USDC source
        uint256 deadline; // shared permit and intent deadline
        uint256 nonce; // must equal nonces(user)
        address integrator; // pool integrator for the whole array (zero for none)
        uint16 integratorBps; // integrator fee, at most the pool's MAX_INTEGRATOR_BPS
        uint8 permitV;
        bytes32 permitR;
        bytes32 permitS;
    }

    event GaslessShield(address indexed user, bytes32 requestsHash, uint256 totalAmount, uint256 nonce);

    /// @notice Verify the intent, consume its nonce, pull USDC with the permit and shield.
    function gaslessShield(
        ShieldIntentParams calldata params,
        bytes calldata intentSig,
        ShieldRequest[] calldata shieldRequests
    ) external;

    function nonces(address user) external view returns (uint256);
    function usdc() external view returns (address);
    function privacyPool() external view returns (address);
    function SHIELD_INTENT_TYPEHASH() external view returns (bytes32);
}
