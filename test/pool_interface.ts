// ABOUTME: Pins the published launch pool interface from its compiled ABI (event topics, adjudicator
// ABOUTME: selectors) and fails when pool-interface/ is stale against contracts/privacy-pool/api (#680).
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expect } from "chai";
import { artifacts } from "hardhat";
import { Interface, ZeroHash } from "ethers";
import {
  generatePoolInterface,
  stalePoolInterfaceFiles,
  writePoolInterface,
} from "../scripts/pool-interface/generate";
import { TokenType, UnshieldType } from "../pool-interface/src/enums";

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

  // WHY: BoundParamsCore is the struct the proof hashes. It reaches the ABI (and so types.ts) only
  // through `hashBoundParams`, which keeps the current VerifierModule's selector.
  it("publishes BoundParamsCore through hashBoundParams", async function () {
    const verifier = new Interface((await artifacts.readArtifact("VerifierModule")).abi);
    expect(pool.getFunction("hashBoundParams")!.selector).to.equal(verifier.getFunction("hashBoundParams")!.selector);
    expect(generatePoolInterface().get("src/generated/types.ts")).to.match(/export interface BoundParamsCore \{/);
  });

  // WHY: ethers v6 decodes every uint8 as a bigint, so number-valued enum constants would never
  // compare equal to decoded values (`0n === 0` is false).
  it("enum constants compare equal to decoded values", function () {
    const npk = "0x" + "11".repeat(32);
    const token = "0x" + "22".repeat(20);
    const data = pool.encodeFunctionResult("preimageOf", [[npk, [TokenType.ERC1155, token, 7n], 5n]]);
    const [preimage] = pool.decodeFunctionResult("preimageOf", data);
    expect(preimage.token.tokenType === TokenType.ERC1155).to.equal(true);

    const verifier = pool.getFunction("verify")!;
    const zeroPoint1 = [[0n, 0n], [0n, 0n]];
    const zeroPoint2 = [[0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n]];
    const tx = [
      [zeroPoint1, zeroPoint2, zeroPoint1], ZeroHash, [], [],
      [0n, 0n, UnshieldType.REDIRECT, 1n, token, ZeroHash, [], ZeroHash, []],
      [npk, [TokenType.ERC20, token, 0n], 0n],
    ];
    const [decoded] = pool.decodeFunctionData(verifier, pool.encodeFunctionData(verifier, [tx]));
    expect(decoded.boundParams.unshield === UnshieldType.REDIRECT).to.equal(true);
  });

  // WHY: fixed-size arrays are distinct shapes (a G1 coordinate is 2 words, a G2 coordinate 4); typing
  // them as plain arrays lets a wrong-length value compile and fail only at encode or proof time.
  it("types fixed-size arrays as tuples", function () {
    const types = generatePoolInterface().get("src/generated/types.ts")!;
    expect(types).to.match(/export interface G1Point \{\n  x: \[bigint, bigint\];\n  y: \[bigint, bigint\];/);
    expect(types).to.match(/export interface G2Point \{\n  x: \[bigint, bigint, bigint, bigint\];/);
    expect(types).to.match(/encryptedBundle: \[string, string, string\];/);
    expect(types).to.match(/ic: G1Point\[\];/);
  });

  // WHY: abi/ and src/generated/ belong to the generator. A file left behind by a renamed or removed
  // interface would still ship to consumers, so the staleness check must catch it and a write must
  // remove it.
  it("treats leftover generated files as stale and removes them on write", function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-interface-"));
    try {
      writePoolInterface(dir);
      expect(stalePoolInterfaceFiles(dir)).to.deep.equal([]);
      fs.writeFileSync(path.join(dir, "abi", "IRemoved.json"), "[]\n");
      fs.writeFileSync(path.join(dir, "src", "generated", "removed.abi.ts"), "export {};\n");
      expect(stalePoolInterfaceFiles(dir)).to.have.members(["abi/IRemoved.json", "src/generated/removed.abi.ts"]);
      writePoolInterface(dir);
      expect(stalePoolInterfaceFiles(dir)).to.deep.equal([]);
      expect(fs.existsSync(path.join(dir, "abi", "IRemoved.json"))).to.equal(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // WHY: the package entry point re-exports the generated index, so it can't drift from the files
  // that are actually generated.
  it("generates an index that re-exports every generated module", function () {
    const files = generatePoolInterface();
    const index = files.get("src/generated/index.ts")!;
    const modules = [...files.keys()].filter((f) => f.startsWith("src/generated/") && f !== "src/generated/index.ts");
    for (const m of modules) {
      expect(index).to.include(`export * from "./${path.basename(m, ".ts")}";`);
    }
  });

  // WHY: every code file starts with a two-line ABOUTME header (repo convention, greppable).
  it("starts every generated TypeScript file with two ABOUTME lines", function () {
    for (const [rel, contents] of generatePoolInterface()) {
      if (!rel.endsWith(".ts")) continue;
      const [first, second] = contents.split("\n");
      expect(first, rel).to.match(/^\/\/ ABOUTME: /);
      expect(second, rel).to.match(/^\/\/ ABOUTME: /);
    }
  });
});
