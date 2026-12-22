// ABOUTME: Entry point of @armada/pool-interface: the launch privacy pool's published ABI, selectors,
// ABOUTME: struct types and enums (#680). Generated parts come from contracts/privacy-pool/api.

export * from "./enums";
export * from "./generated/types";
export * from "./generated/armadaPool.abi";
export * from "./generated/armadaPool.selectors";
export * from "./generated/armadaGaslessShield.abi";
export * from "./generated/armadaGaslessShield.selectors";

/** Interface version. Bumped, with a changelog entry in README.md, on every change (#680). */
export const POOL_INTERFACE_VERSION = "0.1.0-draft.1";
