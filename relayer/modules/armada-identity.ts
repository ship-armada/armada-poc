// ABOUTME: Derives the relayer's 0zk identity with @armada/sdk (BLS12-381 demo branch, #674) and keeps the stock wallet's
// ABOUTME: boot checks: mnemonic present and 12/24 words, operator-published address (if any) must match the derived one.
import type { ArmadaBroadcasterIdentity } from "./broadcaster-fee-verifier";

export interface RelayerArmadaIdentity {
  /** The 0zk address published on `/fees` (broadcaster-fee outputs are routed here). */
  readonly shieldedAddress: string;
  /** Master public key; fee notes (gasless shield, yield redeem) must be keyed to it. */
  readonly masterPublicKey: bigint;
  /** Full identity for binding a decrypted broadcaster-fee note to an on-chain commitment. */
  readonly broadcaster: ArmadaBroadcasterIdentity;
}

/**
 * Throws on misconfiguration (missing / malformed mnemonic, advertised address mismatch) so the relayer fails at
 * boot instead of publishing a wrong broadcaster address — fee outputs built against a wrong address would land in
 * some other wallet, unrecoverably.
 */
export async function deriveRelayerArmadaIdentity(mnemonicRaw: string, advertisedRaw: string): Promise<RelayerArmadaIdentity> {
  const mnemonic = mnemonicRaw.trim();
  if (!mnemonic) {
    throw new Error(
      "[armada-identity] RELAYER_RAILGUN_MNEMONIC is required. Set it in config/local.env (Anvil default mnemonic) " +
        "for local dev, or config/secrets.env (gitignored) for sepolia/prod.",
    );
  }
  const wordCount = mnemonic.split(/\s+/).length;
  if (wordCount !== 12 && wordCount !== 24) {
    throw new Error(`[armada-identity] RELAYER_RAILGUN_MNEMONIC has ${wordCount} words; expected 12 or 24 (BIP39).`);
  }
  const { deriveKeysetFromMnemonic } = await import("@armada/sdk");
  const ks = await deriveKeysetFromMnemonic(mnemonic, 0);
  const advertised = advertisedRaw.trim();
  if (advertised) {
    if (!advertised.startsWith("0zk")) {
      throw new Error(
        `[armada-identity] BROADCASTER_RAILGUN_ADDRESS must be a 0zk address, got something starting with ` +
          `"${advertised.slice(0, 4)}". Unset it or paste the relayer's derived 0zk address.`,
      );
    }
    if (advertised !== ks.shieldedAddress) {
      throw new Error(
        `[armada-identity] BROADCASTER_RAILGUN_ADDRESS (${advertised}) does not match the address derived from ` +
          `RELAYER_RAILGUN_MNEMONIC (${ks.shieldedAddress}). Unset the env or fix the mnemonic / env entry.`,
      );
    }
  }
  return {
    shieldedAddress: ks.shieldedAddress,
    masterPublicKey: ks.masterPublicKey,
    broadcaster: {
      addressData: { masterPublicKey: ks.masterPublicKey, viewingPublicKey: ks.viewingPublicKey },
      viewingPrivateKey: ks.viewingPrivateKey,
    },
  };
}
