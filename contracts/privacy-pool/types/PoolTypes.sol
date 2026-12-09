// SPDX-License-Identifier: MIT
// ABOUTME: ABI-pinned type and constant surface for the Armada privacy pool system.
// ABOUTME: Field names, types, and ordering are consensus-critical; do not reorder or rename.
pragma solidity ^0.8.17;

// Order of the BLS12-381 scalar field. Every field-valued public input must be
// strictly smaller than this value (docs/BLS_PRIMITIVES.md in armada-circuits, section 1).
uint256 constant SNARK_SCALAR_FIELD =
    52435875175126190479447740508185965837690552500527637822603658699938581184513;

/// @notice Token standards the commitment format can describe. Only ERC20 is exercised
///         by the live shield/unshield paths; the other variants remain for ABI
///         compatibility.
enum TokenType {
    ERC20,
    ERC721,
    ERC1155
}

/// @notice How a transaction's unshield output is paid out.
///         NONE: no unshield; NORMAL: pay the recipient encoded in the note;
///         REDIRECT: the hash check binds the output to the submitting caller.
enum UnshieldType {
    NONE,
    NORMAL,
    REDIRECT
}

/// @notice A BLS12-381 G1 point in affine coordinates, in EIP-2537 layout.
/// @dev Each 381-bit base-field coordinate is a 64-byte big-endian value split into
///      [hi, lo] words: hi holds the 16 zero padding bytes and the top 16 value bytes,
///      lo the bottom 32 bytes. abi.encode of this struct is the precompile encoding.
struct G1Point {
    uint256[2] x;
    uint256[2] y;
}

/// @notice A BLS12-381 G2 point in affine coordinates, in EIP-2537 layout.
/// @dev Each coordinate is an Fp2 element c0 + c1*u stored as [c0.hi, c0.lo, c1.hi, c1.lo]
///      (c0 first; no BN254-style swap).
struct G2Point {
    uint256[4] x;
    uint256[4] y;
}

/// @notice A Groth16 proof: two G1 elements and one G2 element.
struct SnarkProof {
    G1Point a;
    G2Point b;
    G1Point c;
}

/// @notice A Groth16 verifying key for one circuit shape, with the G2 elements stored negated.
/// @dev Verification checks e(A,B) * e(alpha1,-beta2) * e(vkX,-gamma2) * e(C,-delta2) == 1, so
///      no base-field arithmetic is needed on-chain.
/// @param artifactsIPFSHash Informational pointer to circuit artifacts; unused by verification
/// @param alpha1 Key element in G1
/// @param beta2Neg Negated key element beta in G2
/// @param gamma2Neg Negated key element gamma in G2
/// @param delta2Neg Negated key element delta in G2
/// @param ic Input-commitment points in G1; length must equal the number of public
///        inputs plus one
struct VerifyingKey {
    string artifactsIPFSHash;
    G1Point alpha1;
    G2Point beta2Neg;
    G2Point gamma2Neg;
    G2Point delta2Neg;
    G1Point[] ic;
}

/// @notice Identifies the token a note is denominated in.
struct TokenData {
    TokenType tokenType;
    address tokenAddress;
    uint256 tokenSubID;
}

/// @notice The data committed into a Merkle leaf: owner key, token, and value.
/// @dev For unshield outputs, `npk` encodes the recipient address.
struct CommitmentPreimage {
    bytes32 npk;
    TokenData token;
    uint120 value;
}

/// @notice Encrypted note data broadcast alongside a shield so the recipient can
///         recover the note off-chain.
struct ShieldCiphertext {
    bytes32[3] encryptedBundle;
    bytes32 shieldKey;
}

/// @notice A single shield request: the commitment preimage plus its ciphertext.
struct ShieldRequest {
    CommitmentPreimage preimage;
    ShieldCiphertext ciphertext;
}

/// @notice Encrypted note data broadcast alongside a transaction commitment.
struct CommitmentCiphertext {
    bytes32[4] ciphertext;
    bytes32 blindedSenderViewingKey;
    bytes32 blindedReceiverViewingKey;
    bytes annotationData;
    bytes memo;
}

/// @notice Transaction fields bound into the proof's public inputs, constraining the
///         execution context (chain, tree, gas floor, optional adapt contract).
struct BoundParams {
    uint16 treeNumber;
    uint72 minGasPrice;
    UnshieldType unshield;
    uint64 chainID;
    address adaptContract;
    bytes32 adaptParams;
    CommitmentCiphertext[] commitmentCiphertext;
}

/// @notice A privacy pool transaction: a proof, its public anchors, the spent
///         nullifiers, the new commitments, the bound parameters, and the optional
///         unshield output note.
struct Transaction {
    SnarkProof proof;
    bytes32 merkleRoot;
    bytes32[] nullifiers;
    bytes32[] commitments;
    BoundParams boundParams;
    CommitmentPreimage unshieldPreimage;
}
