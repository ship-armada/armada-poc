// ABOUTME: Enum values of the launch pool interface. Hand-written because ABIs carry no enum member
// ABOUTME: names; must match the enums in contracts/privacy-pool/api/ArmadaPoolTypes.sol.

// Values are bigint because ethers v6 decodes every uint8 as a bigint; encoding accepts them too.

/** Token standard of a note (ABI `uint8`). Only ERC20 can be shielded or unshielded. */
export const TokenType = { ERC20: 0n, ERC721: 1n, ERC1155: 2n } as const;
export type TokenType = (typeof TokenType)[keyof typeof TokenType];

/** How a transaction's last commitment exits the pool (ABI `uint8`). */
export const UnshieldType = { NONE: 0n, NORMAL: 1n, REDIRECT: 2n } as const;
export type UnshieldType = (typeof UnshieldType)[keyof typeof UnshieldType];
