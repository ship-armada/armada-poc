// ABOUTME: Pins the published launch pool interface from its compiled ABI (event topics, adjudicator
// ABOUTME: selectors) and fails when pool-interface/ is stale against contracts/privacy-pool/api (#680).
import { expect } from "chai";
import { artifacts } from "hardhat";
import { Interface } from "ethers";
import { stalePoolInterfaceFiles } from "../scripts/pool-interface/generate";

describe("Published pool interface (#680)", function () {
  let pool: Interface;

  before(async function () {
    pool = new Interface((await artifacts.readArtifact("IArmadaPool")).abi);
  });

  // WHY: the SDK, the disclosure checker and indexers decode these events by topic0. They keep the
  // current pool's (and PoolSol's) signatures, so existing decoders still apply after the BLS port.
  it("keeps the event topics decoders already use", function () {
    expect(pool.getEvent("Shield")!.topicHash).to.equal("0x3a5b9dc26075a3801a6ddccf95fec485bb7500a91b44cec1add984c21ee6db3b");
    expect(pool.getEvent("Transact")!.topicHash).to.equal("0x56a618cda1e34057b7f849a5792f6c8587a2dbe11c83d0254e72cb3daffda7d1");
    expect(pool.getEvent("Nullified")!.topicHash).to.equal("0x781745c57906dc2f175fec80a9c691744c91c48a34a83672c41c2604774eb11f");
    expect(pool.getEvent("Unshield")!.topicHash).to.equal("0xd93cf895c7d5b2cd7dc7a098b678b3089f37d91f48d9b83a0800a91cbdf05284");
    expect(pool.getEvent("ShieldFeeSet")!.topicHash).to.equal("0x6cee15266afce2d541339ee91ba942dce0986a356d0bbfb2d8eb2195ba9188db");
    expect(pool.getEvent("TransactOwned")!.format("sighash")).to.equal("TransactOwned(uint256,uint256,bytes32[])");
    expect(pool.getEvent("PreimageRecorded")!.format("sighash")).to.equal("PreimageRecorded(bytes32)");
  });

  // WHY: the Nitro adjudicator hard-codes these four selectors (BLS12-381 values for PoolSol's struct
  // layout). The Foundry test pins them on the Solidity side; this pins the ABI consumers receive.
  it("exposes the selectors the adjudicator calls", function () {
    expect(pool.getFunction("transact")!.selector).to.equal("0x6d5bf662");
    expect(pool.getFunction("transactOwned")!.selector).to.equal("0x620ee68a");
    expect(pool.getFunction("preimageOf")!.selector).to.equal("0xaea84375");
    expect(pool.getFunction("ownedNullifierOf")!.selector).to.equal("0x99962f02");
  });

  // WHY: consumers in other repos copy pool-interface/, not the Solidity. A change to the interface
  // that isn't regenerated would ship them a stale ABI; regenerate with
  // `npx ts-node scripts/pool-interface/generate.ts` and record it in pool-interface/README.md.
  it("pool-interface/ is generated from the current interface", function () {
    expect(stalePoolInterfaceFiles()).to.deep.equal([]);
  });
});
