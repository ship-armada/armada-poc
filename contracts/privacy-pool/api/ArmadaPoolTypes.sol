// SPDX-License-Identifier: MIT
// ABOUTME: Types of the launch pool's published external interface (#680): PoolSol's struct layout
// ABOUTME: (9-field BoundParams, 6-field Transaction) with BLS12-381 proof points.
pragma solidity ^0.8.17;

/// @title IArmadaPoolTypes
/// @notice Struct and enum types of the launch privacy pool's external interface.
/// @dev This is the target surface the off-chain lanes build against. The current pool
///      (`PrivacyPool`, BN254) does not implement it yet; K-4, K-7, K-8 and K-9 bring it there.
///      Field order and types are ABI: they fix the selectors the Nitro adjudicator hard-codes.
///      See `pool-interface/README.md` for the rules behind each type.
interface IArmadaPoolTypes {
    /// @notice Token standard of a note. Only ERC20 can be shielded or unshielded.
    enum TokenType {
        ERC20,
        ERC721,
        ERC1155
    }

    /// @notice How a transaction's last commitment exits the pool.
    /// @dev NONE: no unshield. NORMAL: pay `address(uint160(unshieldPreimage.npk))`.
    ///      REDIRECT: unsupported; any transaction using it reverts (as in PoolSol). Kept so the
    ///      enum's ABI values stay as they are.
    enum UnshieldType {
        NONE,
        NORMAL,
        REDIRECT
    }

    /// @notice A BLS12-381 G1 point in EIP-2537 layout: each Fp coordinate as [hi, lo].
    struct G1Point {
        uint256[2] x;
        uint256[2] y;
    }

    /// @notice A BLS12-381 G2 point in EIP-2537 layout: each Fp2 coordinate as
    ///         [c0.hi, c0.lo, c1.hi, c1.lo].
    struct G2Point {
        uint256[4] x;
        uint256[4] y;
    }

    /// @notice A Groth16 proof.
    struct SnarkProof {
        G1Point a;
        G2Point b;
        G1Point c;
    }

    /// @notice A Groth16 verifying key for one circuit shape. G2 elements are stored negated.
    /// @dev Keys are fixed at deploy in key-data contracts (K-8); this is the decoded form the
    ///      key views return. K-8 may change this struct; announced on #680 if it does.
    struct VerifyingKey {
        string artifactsIPFSHash;
        G1Point alpha1;
        G2Point beta2Neg;
        G2Point gamma2Neg;
        G2Point delta2Neg;
        G1Point[] ic;
    }

    /// @notice Identifies a token: standard, address and (for non-ERC20) sub-ID.
    struct TokenData {
        TokenType tokenType;
        address tokenAddress;
        uint256 tokenSubID;
    }

    /// @notice A note's preimage. For an unshield output, `npk` encodes the recipient address.
    /// @dev commitment = Poseidon(npk, tokenID, value); tokenID is the zero-extended address for ERC20.
    struct CommitmentPreimage {
        bytes32 npk;
        TokenData token;
        uint120 value;
    }

    /// @notice Encrypted note data broadcast with a shield.
    struct ShieldCiphertext {
        bytes32[3] encryptedBundle;
        bytes32 shieldKey;
    }

    /// @notice One note to shield: its preimage (gross value) and its ciphertext.
    struct ShieldRequest {
        CommitmentPreimage preimage;
        ShieldCiphertext ciphertext;
    }

    /// @notice Encrypted note data for one transaction output.
    struct CommitmentCiphertext {
        bytes32[4] ciphertext;
        bytes32 blindedSenderViewingKey;
        bytes32 blindedReceiverViewingKey;
        bytes annotationData;
        bytes memo;
    }

    /// @notice The seven BoundParams fields the proof binds (the argument of `hashBoundParams`).
    /// @dev The proof's second public input is
    ///      `uint256(keccak256(abi.encode(BoundParamsCore))) % SNARK_SCALAR_FIELD`. Its encoding is
    ///      byte-identical to the current pool's 7-field BoundParams, so circuits are unchanged.
    struct BoundParamsCore {
        uint16 treeNumber;
        uint72 minGasPrice;
        UnshieldType unshield;
        uint64 chainID;
        address adaptContract;
        bytes32 adaptParams;
        CommitmentCiphertext[] commitmentCiphertext;
    }

    /// @notice Transaction fields bound into (or checked alongside) the proof.
    /// @dev The first seven fields are BoundParamsCore and are hashed into the proof.
    ///      `ownerField`: zero on `transact`; on `transactOwned` it is the owning address,
    ///      `bytes32(uint256(uint160(owner)))`, and it is the owned proof's last public input.
    ///      `publicOutputs`: disclosed output preimages, empty or index-aligned with `commitments`;
    ///      an entry with `npk == 0` is not disclosed; any other must hash to its commitment and is
    ///      recorded (`preimageOf`).
    ///      Neither of the last two fields is part of the BoundParams hash.
    struct BoundParams {
        uint16 treeNumber;
        uint72 minGasPrice;
        UnshieldType unshield;
        uint64 chainID;
        address adaptContract;
        bytes32 adaptParams;
        CommitmentCiphertext[] commitmentCiphertext;
        bytes32 ownerField;
        CommitmentPreimage[] publicOutputs;
    }

    /// @notice A pool transaction: proof, anchors, spent nullifiers, new commitments, bound
    ///         parameters and the optional unshield output.
    /// @dev With an unshield, the last commitment must equal the hash of `unshieldPreimage`.
    struct Transaction {
        SnarkProof proof;
        bytes32 merkleRoot;
        bytes32[] nullifiers;
        bytes32[] commitments;
        BoundParams boundParams;
        CommitmentPreimage unshieldPreimage;
    }

    /// @notice Where a recorded leaf sits: tree and leaf index within that tree.
    struct LeafPosition {
        uint256 treeNumber;
        uint256 startPosition;
    }
}
