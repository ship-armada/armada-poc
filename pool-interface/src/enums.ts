// ABOUTME: Enum values of the launch pool interface. Hand-written because ABIs carry no enum member
// ABOUTME: names; must match the enums in contracts/privacy-pool/api/ArmadaPoolTypes.sol.

/** Token standard of a note (ABI `uint8`). Only ERC20 can be shielded or unshielded. */
export const TokenType = { ERC20: 0, ERC721: 1, ERC1155: 2 } as const;
export type TokenType = (typeof TokenType)[keyof typeof TokenType];

/** How a transaction's last commitment exits the pool (ABI `uint8`). */
export const UnshieldType = { NONE: 0, NORMAL: 1, REDIRECT: 2 } as const;
export type UnshieldType = (typeof UnshieldType)[keyof typeof UnshieldType];
