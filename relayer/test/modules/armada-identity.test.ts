// ABOUTME: Tests the relayer's @armada/sdk identity derivation (BLS12-381 demo branch): the boot checks carried over
// ABOUTME: from the stock wallet (mnemonic, advertised-address cross-check) and determinism.
import { expect } from "chai";
import { deriveRelayerArmadaIdentity } from "../../modules/armada-identity";

const MNEMONIC = "test test test test test test test test test test test junk";

describe("deriveRelayerArmadaIdentity", function () {
  this.timeout(30_000);

  it("derives a deterministic 0zk identity", async () => {
    // WHY: a restart must re-derive the same broadcaster address, or published fee routing breaks.
    const a = await deriveRelayerArmadaIdentity(MNEMONIC, "");
    const b = await deriveRelayerArmadaIdentity(MNEMONIC, "");
    expect(a.shieldedAddress).to.equal(b.shieldedAddress).and.to.match(/^0zk/);
    expect(a.masterPublicKey).to.equal(b.masterPublicKey);
    expect(a.broadcaster.addressData.masterPublicKey).to.equal(a.masterPublicKey);
  });

  it("rejects a missing or malformed mnemonic", async () => {
    // WHY: without a valid mnemonic the relayer cannot verify fees; fail at boot, not at the first request.
    await expectReject(deriveRelayerArmadaIdentity("  ", ""), /required/);
    await expectReject(deriveRelayerArmadaIdentity("one two three", ""), /expected 12 or 24/);
  });

  it("accepts a matching advertised address and rejects a mismatched or non-0zk one", async () => {
    // WHY: a wrong published address would send users' fee outputs to another wallet, unrecoverably.
    const { shieldedAddress } = await deriveRelayerArmadaIdentity(MNEMONIC, "");
    await deriveRelayerArmadaIdentity(MNEMONIC, shieldedAddress);
    await expectReject(deriveRelayerArmadaIdentity(MNEMONIC, "0x1234"), /must be a 0zk address/);
    const other = await deriveRelayerArmadaIdentity("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", "");
    await expectReject(deriveRelayerArmadaIdentity(MNEMONIC, other.shieldedAddress), /does not match/);
  });
});

async function expectReject(p: Promise<unknown>, re: RegExp) {
  let err: unknown;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect((err as Error)?.message).to.match(re);
}
