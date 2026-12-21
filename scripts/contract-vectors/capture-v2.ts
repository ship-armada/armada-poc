// ABOUTME: Golden-vector capture for the post-drift delta corpus (v2, deviations D-15..D-18).
// ABOUTME: Runs against a fresh fixturenet deployed from the current pool contracts.
/**
 * Golden-vector capture — POST-DRIFT DELTA corpus (v2).
 *
 * Captures the behavioral surface that main absorbed after the original
 * (pre-drift) corpus was captured: the M0-era fixes now ported into the
 * rewritten contracts (deviation register D-15..D-18). Runs against a fresh
 * fixturenet deployed from the CURRENT (main-behavior) contracts; replay of
 * this corpus against the rewritten contracts is the post-drift equivalence
 * gate. The original 71-vector corpus (contract-vectors/) remains the
 * pre-drift regression record.
 *
 * Covered:
 *   - adapterRegistry privilege (set-once, registry-derived fee exemption)
 *   - token blocklist admin + blocked-shield revert + USDC unblockable
 *   - deployer-gated initialize (non-deployer revert)
 *   - reentrancy guard on shield (MaliciousReentrantToken)
 *
 * No vector needs a proof. The pool is single-chain (#681), so the corpus has no cross-chain
 * vectors. Unshield behavior is covered by the Foundry and Hardhat suites, since it needs proofs.
 *
 * Prerequisites: identical boot to the v1 corpus (see README.md), then:
 *   npx hardhat run scripts/contract-vectors/capture-v2.ts --network hub
 * Output: test-foundry/fixtures/contract-vectors-v2/ (override with
 * CAPTURE_OUT_DIR when capturing from a baseline worktree).
 */

import { ethers } from "hardhat";
import { Interface } from "ethers";
import * as path from "path";

import { toHex, writeJSON } from "./lib/util";
import { Recorder } from "./lib/recorder";
import { deployMock } from "./lib/mock-contracts";
import { erc20Token, initPoseidon, makeShieldRequest } from "./lib/builders";

const OUT_DIR = process.env.CAPTURE_OUT_DIR
  ? path.resolve(process.env.CAPTURE_OUT_DIR)
  : path.join(__dirname, "..", "..", "test-foundry", "fixtures", "contract-vectors-v2");

const ONE_USDC = 1_000_000n;

const BALANCE_TRACKED = (book: Record<string, string>) =>
  (["POOL", "ALICE", "BOB", "CAROL", "TREASURY", "DEPLOYER"] as const)
    .filter((l) => book[l])
    .map((l) => [l, book[l]] as [string, string]);

async function main() {
  const signers = await ethers.getSigners();
  const [deployer, alice, bob, carol] = signers;
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (chainId !== 31337) throw new Error("capture must run on the local hub fixturenet");

  const poolDeployment = require("../../deployments/privacy-pool-hub.json");
  const feeModuleDeployment = require("../../deployments/fee-module-hub.json");
  const govDeployment = require("../../deployments/governance-hub.json");

  const book: Record<string, string> = {
    DEPLOYER: deployer.address,
    ALICE: alice.address,
    BOB: bob.address,
    CAROL: carol.address,
    TREASURY: govDeployment.contracts.treasury,
    POOL: poolDeployment.contracts.privacyPool,
    VERIFIER_MODULE: poolDeployment.contracts.verifierModule,
    USDC: poolDeployment.cctp.usdc,
    FEE_MODULE: feeModuleDeployment.contracts.feeModuleProxy,
  };

  const pool = await ethers.getContractAt("PrivacyPool", book.POOL);
  const usdc = await ethers.getContractAt("MockUSDCV2", book.USDC);

  const poolIface = pool.interface as Interface;

  await initPoseidon();

  // ── Capture-only mocks + funding (genesis; replay-check replicates exactly) ─
  const mockPause = await deployMock(deployer, "MockShieldPauseController");
  const mockFee = await deployMock(deployer, "MockConfigurableFeeModule");
  const mockRegistry = await deployMock(deployer, "MockAdapterRegistry");
  const evilFactory = await ethers.getContractFactory("MaliciousReentrantToken");
  const evil = await evilFactory.deploy();
  await evil.waitForDeployment();
  const evilAddr = await evil.getAddress();
  book.MOCK_PAUSE = mockPause.address;
  book.MOCK_FEE_MODULE = mockFee.address;
  book.MOCK_ADAPTER_REGISTRY = mockRegistry.address;
  book.MALICIOUS_TOKEN = evilAddr;

  await (await usdc.mint(alice.address, 10_000n * ONE_USDC)).wait();
  await (await usdc.mint(bob.address, 1_000n * ONE_USDC)).wait();
  await (await usdc.mint(carol.address, 1_000n * ONE_USDC)).wait();
  await (await usdc.connect(alice).approve(book.POOL, ethers.MaxUint256)).wait();
  await (await usdc.connect(bob).approve(book.POOL, ethers.MaxUint256)).wait();
  await (await usdc.connect(carol).approve(book.POOL, ethers.MaxUint256)).wait();
  await (await evil.mint(alice.address, 100n * ONE_USDC)).wait();
  const evilToken = await ethers.getContractAt("MaliciousReentrantToken", evilAddr);
  await (await evilToken.connect(alice).approve(book.POOL, ethers.MaxUint256)).wait();

  const FUNDING_SETUP = [
    "MockUSDCV2 mints (ALICE 10_000, BOB 1_000, CAROL 1_000 USDC) + max approvals to POOL",
    "MaliciousReentrantToken mint(ALICE, 100) + approve(POOL, max)",
    "Genesis mocks: MockShieldPauseController, MockConfigurableFeeModule, MockAdapterRegistry, MaliciousReentrantToken (deploy order is load-bearing for address determinism)",
  ];

  const recorder = new Recorder({
    outDir: OUT_DIR,
    pool,
    usdc,
    decoders: [pool.interface, usdc.interface],
    addressBook: book,
    chainId,
    deployments: {
      privacyPool: "deployments/privacy-pool-hub.json",
      cctp: "deployments/hub-v3.json",
      feeModule: "deployments/fee-module-hub.json",
      governance: "deployments/governance-hub.json",
    },
  });

  const balances = () => BALANCE_TRACKED(book);

  const admin = async (
    id: string,
    description: string,
    fn: string,
    args: any[],
    opts: { expectRevert?: boolean; expectReason?: string; dependsOn?: string[]; postReads?: any[] } = {}
  ) => {
    await recorder.capture({
      meta: { id, category: "admin", description, specRefs: ["§5.4"], dependsOn: opts.dependsOn ?? [] },
      from: deployer, fromLabel: "DEPLOYER", to: book.POOL, toLabel: "POOL",
      calldata: poolIface.encodeFunctionData(fn, args),
      decodedCall: { function: fn, args },
      expectRevert: opts.expectRevert,
      expectReason: opts.expectReason,
      balancesOf: balances(),
      postReads: opts.postReads,
    });
  };

  // ═══ 1. Flat fee is not settable while the fee module is wired (D-24, #155) ═══
  // The deploy sequence wires the fee module, so shields below are priced by it (50 bps base take).
  await admin(
    "v2-admin-set-shield-fee-fee-module-active-revert",
    "Owner's flat shield-fee change is rejected while the fee module is wired (D-24, #155): the flat fee applies only without a fee module.",
    "setShieldFee", [50],
    { expectRevert: true, expectReason: "PrivacyPool: use fee module",
      postReads: [{ key: "pool.shieldFee", read: () => pool.shieldFee() }] }
  );

  // ═══ 2. Adapter registry privilege (D-18) ═══
  await recorder.capture({
    meta: {
      id: "v2-admin-set-adapter-registry",
      category: "admin",
      description: "Owner sets the timelock-governed adapter registry (set-once). Setup tx authorizes CAROL in the mock registry — CAROL's next shield pays no fee.",
      specRefs: ["§5.4", "§7.3"],
      dependsOn: [],
      setup: [...FUNDING_SETUP, "MockAdapterRegistry.setAuthorized(CAROL, true)"],
    },
    setupTxs: [{
      from: deployer, fromLabel: "DEPLOYER",
      to: mockRegistry.address, toLabel: "MOCK_ADAPTER_REGISTRY",
      calldata: (mockRegistry.contract.interface as Interface).encodeFunctionData("setAuthorized", [carol.address, true]),
      description: "authorize CAROL in the mock registry",
    }],
    from: deployer, fromLabel: "DEPLOYER", to: book.POOL, toLabel: "POOL",
    calldata: poolIface.encodeFunctionData("setAdapterRegistry", [mockRegistry.address]),
    decodedCall: { function: "setAdapterRegistry", args: { registry: mockRegistry.address } },
    balancesOf: balances(),
    postReads: [{ key: "pool.adapterRegistry", read: () => pool.adapterRegistry() }],
  });

  await admin(
    "v2-admin-set-adapter-registry-twice-revert",
    "Second setAdapterRegistry reverts — the registry is immutable once set (owner has no path to grant shield privilege after configuration).",
    "setAdapterRegistry", [mockRegistry.address],
    { expectRevert: true, expectReason: "PrivacyPool: registry already set",
      dependsOn: ["v2-admin-set-adapter-registry"] }
  );

  // ═══ 3. Privilege-derived shields ═══
  {
    const req = makeShieldRequest("v2-shield-privileged-adapter", erc20Token(book.USDC), 20n * ONE_USDC);
    await recorder.capture({
      meta: {
        id: "v2-shield-privileged-adapter",
        category: "shield",
        description: "CAROL (authorized in the registry) shields 20 USDC with the fee module wired (50 bps base take): fee = 0, full value committed (D-18 registry-derived exemption).",
        specRefs: ["§7.1", "§7.3"],
        dependsOn: ["v2-admin-set-adapter-registry"],
        setup: FUNDING_SETUP,
      },
      from: carol, fromLabel: "CAROL", to: book.POOL, toLabel: "POOL",
      calldata: poolIface.encodeFunctionData("shield", [[req], ethers.ZeroAddress]),
      decodedCall: { function: "shield", args: { requests: [req], integrator: ethers.ZeroAddress } },
      balancesOf: balances(),
    });
  }
  {
    const req = makeShieldRequest("v2-shield-unprivileged-with-registry", erc20Token(book.USDC), 20n * ONE_USDC);
    await recorder.capture({
      meta: {
        id: "v2-shield-unprivileged-with-registry",
        category: "shield",
        description: "BOB (NOT in the registry) shields 20 USDC with the registry set: the fee module's 50 bps fee is charged and sent to treasury — proves the retired privilegedShieldCallers map is inert (D-18).",
        specRefs: ["§7.1", "§7.3"],
        dependsOn: ["v2-shield-privileged-adapter"],
        setup: FUNDING_SETUP,
      },
      from: bob, fromLabel: "BOB", to: book.POOL, toLabel: "POOL",
      calldata: poolIface.encodeFunctionData("shield", [[req], ethers.ZeroAddress]),
      decodedCall: { function: "shield", args: { requests: [req], integrator: ethers.ZeroAddress } },
      balancesOf: balances(),
    });
  }

  // ═══ 4. Token blocklist (D-18) ═══
  await admin(
    "v2-admin-add-to-blocklist",
    "Owner blocklists the MOCK_PAUSE address (standing in for a token). Emits AddToBlocklist; blocked tokens cannot be SHIELDED but existing notes stay exitable.",
    "addToBlocklist", [[mockPause.address]],
    { dependsOn: [],
      postReads: [{ key: `pool.tokenBlocklist[${mockPause.address}]`, read: () => pool.tokenBlocklist(mockPause.address) }] }
  );
  {
    const req = makeShieldRequest("v2-shield-blocked-token-revert", erc20Token(mockPause.address), ONE_USDC);
    await recorder.capture({
      meta: {
        id: "v2-shield-blocked-token-revert",
        category: "shield",
        description: "Shield of a blocklisted token reverts in preimage validation (spec §7.1(a)) before any token movement.",
        specRefs: ["§7.1"],
        dependsOn: ["v2-admin-add-to-blocklist"],
        setup: FUNDING_SETUP,
      },
      from: alice, fromLabel: "ALICE", to: book.POOL, toLabel: "POOL",
      calldata: poolIface.encodeFunctionData("shield", [[req], ethers.ZeroAddress]),
      decodedCall: { function: "shield", args: { requests: [req], integrator: ethers.ZeroAddress } },
      expectRevert: true, expectReason: "ShieldModule: Token blocked",
      balancesOf: balances(),
    });
  }
  await admin(
    "v2-admin-block-usdc-revert",
    "Blocking the pool's core USDC asset reverts — the owner's blocklist power can never stop USDC deposits (D-18, #369).",
    "addToBlocklist", [[book.USDC]],
    { expectRevert: true, expectReason: "PrivacyPool: cannot block USDC",
      dependsOn: ["v2-admin-add-to-blocklist"] }
  );
  await admin(
    "v2-admin-remove-from-blocklist",
    "Owner removes the block (idempotent cleanup; end state: blocklist empty).",
    "removeFromBlocklist", [[mockPause.address]],
    { dependsOn: ["v2-shield-blocked-token-revert", "v2-admin-block-usdc-revert"],
      postReads: [{ key: `pool.tokenBlocklist[${mockPause.address}]`, read: () => pool.tokenBlocklist(mockPause.address) }] }
  );

  // ═══ 5. Deployer-gated initialize (D-18) ═══
  {
    const freshFactory = await ethers.getContractFactory("PrivacyPool");
    // Deploy the fresh pool as a setupTx (creation tx) so replay reproduces it
    // at the same deterministic address (same deployer nonce position).
    const deployNonce = await deployer.getNonce();
    const freshAddr = ethers.getCreateAddress({ from: deployer.address, nonce: deployNonce });
    await recorder.capture({
      meta: {
        id: "v2-initialize-nondeployer-revert",
        category: "admin",
        description: "initialize() from a non-deployer reverts (OQ-7 closed, D-18): a front-runner cannot initialize a freshly deployed pool with malicious params.",
        specRefs: ["§5.1"],
        setup: ["Freshly deployed uninitialized PrivacyPool (setupTx creation; captured init args are dummy addresses — the deployer check fires first)"],
      },
      setupTxs: [{
        from: deployer, fromLabel: "DEPLOYER",
        to: "", toLabel: "CREATE",
        calldata: freshFactory.bytecode,
        description: "deploy a fresh uninitialized PrivacyPool",
      }],
      from: alice, fromLabel: "ALICE", to: freshAddr, toLabel: "FRESH_POOL",
      calldata: poolIface.encodeFunctionData("initialize", [
        deployer.address, deployer.address, deployer.address, deployer.address,
        book.USDC, deployer.address, deployer.address,
      ]),
      decodedCall: { function: "initialize", args: { note: "dummy module/usdc/owner/treasury args — deployer check fires first" } },
      expectRevert: true, expectReason: "PrivacyPool: Only deployer",
      balancesOf: balances(),
    });
  }

  // ═══ 6. Reentrancy guard (D-18) ═══
  {
    await recorder.capture({
      meta: {
        id: "v2-shield-reentrancy-revert",
        category: "edge",
        description: "Shield with MaliciousReentrantToken: the token's transferFrom re-enters pool.shield mid-deposit; the router's nonReentrant guard fires (D-18).",
        specRefs: ["§5.2", "D-18"],
        dependsOn: [],
        setup: [...FUNDING_SETUP, "MaliciousReentrantToken.setAttack(POOL, 1=shield)"],
      },
      setupTxs: [{
        from: deployer, fromLabel: "DEPLOYER",
        to: evilAddr, toLabel: "MALICIOUS_TOKEN",
        calldata: (evilToken.interface as Interface).encodeFunctionData("setAttack", [book.POOL, 1]),
        description: "arm the reentrancy attack against pool.shield",
      }],
      from: alice, fromLabel: "ALICE", to: book.POOL, toLabel: "POOL",
      calldata: poolIface.encodeFunctionData("shield", [
        [makeShieldRequest("v2-shield-reentrancy-revert", erc20Token(evilAddr), ONE_USDC)],
        ethers.ZeroAddress,
      ]),
      decodedCall: { function: "shield", args: { note: "single 1-token shield of MALICIOUS_TOKEN", integrator: ethers.ZeroAddress } },
      expectRevert: true, expectReason: "PrivacyPool: reentrant call",
      balancesOf: balances(),
    });
  }

  // ═══ Manifest ═══
  const manifest = {
    version: 2,
    generatedAt: new Date().toISOString(),
    generator: "scripts/contract-vectors/capture-v2.ts",
    network: {
      name: "local fixturenet (Anvil hub chain)",
      chainId,
      rpc: "http://localhost:8545",
    },
    proofPolicy: {
      summary: "No vector needs a proof. The pool is single-chain (#681); unshield behavior needs proofs and is covered by the Foundry and Hardhat suites.",
    },
    bootCommands: [
      "anvil --port 8545 --chain-id 31337 --block-time 1 --accounts 200",
      "source config/local.env",
      "npm run compile",
      "npm run deploy:cctp:hub",
      "npm run deploy:aave:hub",
      "npm run deploy:governance",
      "npm run deploy:privacy-pool:hub",
      "npm run deploy:gasless-wrapper:hub",
      "npm run deploy:yield:hub",
      "npm run deploy:fee-module",
      "npx hardhat run scripts/contract-vectors/capture-v2.ts --network hub",
    ],
    addressBook: book,
    notes: [
      "Delta corpus for the post-drift behavior (main absorbed M0-era fixes after the v1 corpus): replay against the rewritten contracts is the post-drift equivalence gate.",
      "Genesis deploy order is load-bearing: MockShieldPauseController, MockConfigurableFeeModule, MockAdapterRegistry, MaliciousReentrantToken, then funding/approvals (see replay-check.ts).",
      "Replay requires the fixturenet booted with --timestamp <generatedAt unix> (EIP-2612-free corpus, but keep the harness invariant).",
    ],
    vectors: recorder.entries,
  };
  writeJSON(path.join(OUT_DIR, "manifest.json"), manifest);

  console.log(`\n=== v2 capture complete: ${recorder.entries.length} vectors ===`);
  console.log(`Output: ${OUT_DIR}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
