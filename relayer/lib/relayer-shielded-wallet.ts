// ABOUTME: The relayer's shielded identity as the fee verifiers see it: its master public key, plus (stock engine only)
// ABOUTME: the engine's note-extraction helper. On the BLS12-381 demo branch it comes from @armada/sdk (#674).
import type { RailgunWallet } from "@railgun-community/engine";

export interface RelayerShieldedWallet {
  /** The relayer's master public key (encoded in its 0zk address); fee notes must be keyed to it. */
  readonly masterPublicKey: bigint;
  /**
   * Stock Railgun engine note extraction, used only by the stock broadcaster-fee path. Absent when the relayer
   * runs on @armada/sdk (the BLS12-381 demo branch disables the BN254-only stock engine).
   */
  readonly extractFirstNoteERC20AmountMap?: RailgunWallet["extractFirstNoteERC20AmountMap"];
}
