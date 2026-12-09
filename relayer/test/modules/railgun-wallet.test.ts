// ABOUTME: BLS12-381 demo branch (#674): the relayer's 0zk identity derives through @armada/sdk (deterministic,
// ABOUTME: 0zk-shaped), and the BN254-only stock engine refuses to start instead of deriving an unusable identity.

import { expect } from "chai";
import { initializeEngine, STOCK_ENGINE_DISABLED_MESSAGE } from "../../../lib/sdk/init";
import { deriveKeysetFromMnemonic } from "@armada/sdk";

// Anvil's publicly-known test mnemonic.
const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

describe("Relayer shielded identity — BLS12-381 demo branch", function () {
  this.timeout(30_000);

  it("derives the same 0zk address for the same mnemonic on every derivation", async () => {
    // WHY: a relayer restart must re-derive the SAME wallet identity, or /fees would advertise a new
    // broadcaster address and earlier fee outputs would be stranded. On this branch the identity comes
    // from @armada/sdk (BLS12-381 / Jubjub), so the invariant is pinned there.
    const a = await deriveKeysetFromMnemonic(ANVIL_MNEMONIC, 0);
    const b = await deriveKeysetFromMnemonic(ANVIL_MNEMONIC, 0);
    expect(a.shieldedAddress).to.equal(b.shieldedAddress);
  });

  it("produces an address with the 0zk-prefixed bech32 shape the protocol expects", async () => {
    // WHY: the frontend validates recipient addresses by this shape; a change in encoding would break it.
    const { shieldedAddress } = await deriveKeysetFromMnemonic(ANVIL_MNEMONIC, 0);
    expect(shieldedAddress).to.match(/^0zk[0-9a-z]+$/);
  });

  it("refuses to start the BN254-only stock engine", async () => {
    // WHY: the stock engine would derive a BN254 identity and build BN254 notes/proofs the BLS12-381 pool
    // rejects; failing loudly is safer than a relayer that silently cannot be paid.
    let error: unknown;
    try {
      await initializeEngine("armadarlytst");
    } catch (e) {
      error = e;
    }
    expect((error as Error)?.message).to.equal(STOCK_ENGINE_DISABLED_MESSAGE);
  });
});
