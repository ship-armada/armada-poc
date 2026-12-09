// ABOUTME: BLS12-381 demo end-to-end (#674): shield, private transfers (1x2, 2x2), unshield, yield lend + redeem, then one
// ABOUTME: real proof per circuit shape (all 19), each verified on-chain by the EIP-2537 verifier. Uses only @armada/sdk.
/**
 * Prerequisites (local):
 *   npm run chains                                   # terminal 1
 *   source config/local.env && npm run setup         # terminal 2 (circuits from ../armada-circuits/build)
 *   npx hardhat run scripts/capture/e2e-bls.ts --network hub
 *
 * Optional: E2E_BLS_SKIP_SHAPES=1 runs only the shield / transfer / unshield / yield scenarios.
 *
 * Sepolia (`source config/sepolia.env`, `--network sepoliaHub`, ARMADA_DEPLOYMENTS_DIR for the instance): the
 * deployer plays every EVM role (no mintable USDC, one funded account), amounts are scaled down, and the shape
 * sweep covers 2x3 and 8x4 only. The deployer needs ≈10 USDC on the hub.
 * Writes a per-shape table (prove time, gas, calldata size) to stdout for the M7 benchmarks.
 */

import { ethers } from 'hardhat';
import type { Signer } from 'ethers';
import { createNonceManager, loadDeployment } from '../deploy-utils';
import { isLocal } from '../../config/networks';
import { getArtifact } from '../../lib/sdk/armada-artifacts';
import {
  createArmadaSdk,
  createSnarkjsProver,
  MemoryStorageAdapter,
  deriveKeyset,
  buildShieldRequest,
  generateShieldPrivateKey,
  buildLendAndShieldCalldata,
  buildRedeemAndShieldCalldata,
  encodeYieldDepositBinding,
  encodeYieldRedeemBinding,
} from '@armada/sdk';
import type { ArtifactSource, CircuitShape, FeeQuote } from '@armada/sdk';
import { getTokenDataERC20, getTokenDataHash, initPoseidonPromise } from '@armada/sdk/core';

const SHAPES: Array<[number, number]> = [
  [1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3], [3, 1], [3, 2], [3, 3], [4, 1],
  [4, 2], [4, 3], [5, 1], [5, 2], [6, 1], [6, 2], [7, 1], [8, 1], [8, 4],
];
const ONE_USDC = 1_000_000n;
const LOCAL = isLocal();
const SUFFIX = LOCAL ? '' : '-sepolia';
/** Scenario amounts: full-size locally; scaled down on Sepolia (real test USDC). */
const AMT = LOCAL
  ? { aliceShield: 10n * ONE_USDC, transfer: 3n * ONE_USDC, aliceSecond: 5n * ONE_USDC, aliceKeep: ONE_USDC, unshield: 2n * ONE_USDC, carolShield: 5n * ONE_USDC, lend: 3n * ONE_USDC, shapeNote: ONE_USDC }
  : { aliceShield: 2n * ONE_USDC, transfer: 500_000n, aliceSecond: ONE_USDC, aliceKeep: 100_000n, unshield: 200_000n, carolShield: 3n * ONE_USDC, lend: 2n * ONE_USDC, shapeNote: 100_000n };
const SWEEP: Array<[number, number]> = LOCAL ? SHAPES : [[2, 3], [8, 4]];
const fmt = (v: bigint): string => ethers.formatUnits(v, 6);
/** Per-run salt on persistent chains so a re-run starts from fresh, empty identities (0 on a fresh Anvil). */
const RUN_SALT = LOCAL ? 0 : Math.floor(Math.random() * 256);
const rootFor = (tag: number): Uint8Array => {
  const r = new Uint8Array(32);
  r[0] = 0xb1;
  r[1] = 0x5;
  r[2] = RUN_SALT;
  r[31] = tag;
  return r;
};

/** Lagging-backend symptoms on load-balanced public RPCs (shortcuts register S9: the SDK should absorb these). */
function isTransientRpcError(e: unknown): boolean {
  const err = e as { code?: string; message?: string; error?: { message?: string } };
  if (err.code === 'ROOT_MISMATCH') return true;
  const msg = `${err.message ?? ''} ${err.error?.message ?? ''}`;
  return /beyond current head|header not found|unknown block/i.test(msg);
}

/**
 * Wallet sync that tolerates load-balanced public RPCs: a backend can momentarily lag the one that served the logs,
 * so the SDK's root check (`ROOT_MISMATCH`) or a log query past that backend's head can fail transiently. Retry a few
 * times; a persistent failure still throws.
 */
async function syncWithRetry(w: { sync: () => Promise<unknown> }, attempts = 6): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await w.sync();
      return;
    } catch (e) {
      if (!isTransientRpcError(e) || i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

/**
 * Re-sync `w` until `read()` satisfies `ok`, or time out. Public RPC backends can lag the block a transaction was
 * mined in, so a wallet sync right after a receipt may not see the new events yet. Returns on the first try on Anvil.
 */
async function syncUntil(
  w: { sync: () => Promise<unknown> },
  read: () => Promise<bigint>,
  ok: (v: bigint) => boolean,
  label: string,
  timeoutMs = 180_000,
): Promise<bigint> {
  const t0 = Date.now();
  for (;;) {
    await syncWithRetry(w);
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${label} (last value ${v})`);
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function main() {
  console.log('='.repeat(64));
  console.log('  BLS12-381 demo end-to-end (#674): real Groth16/BLS12-381 proofs on-chain');
  console.log('='.repeat(64));
  await initPoseidonPromise;

  const deployments = loadDeployment(`privacy-pool-hub${SUFFIX}.json`);
  if (!deployments) throw new Error('privacy-pool-hub.json not found — run `npm run setup` first');
  const chainId: number = deployments.chainId;
  const deployBlock: number = deployments.deployBlock ?? 0;
  const signers = await ethers.getSigners();
  const funder = signers[0]; // deployer: the MockUSDCV2 minter locally; the USDC holder on Sepolia
  /** EVM account for role `i`: distinct Anvil accounts locally, the deployer on Sepolia. */
  const evmActor = (i: number) => (LOCAL ? signers[i] : signers[0]);
  // Explicit nonces on public testnets (load-balanced RPCs track nonces inconsistently); a no-op on Anvil. On
  // Sepolia every role is the deployer, so one manager covers every transaction this script sends.
  const nm = await createNonceManager(signers[0]);

  const privacyPool = await ethers.getContractAt('PrivacyPool', deployments.contracts.privacyPool);
  const poolAddress = (await privacyPool.getAddress()) as `0x${string}`;
  const usdc = await ethers.getContractAt('MockUSDCV2', deployments.cctp.usdc); // ERC20 surface only on Sepolia
  const usdcAddress = (await usdc.getAddress()) as `0x${string}`;
  const usdcTokenHash = getTokenDataHash(getTokenDataERC20(usdcAddress));

  // ── The deployed pool must really verify proofs (no bypass): an all-zero proof is rejected. ──
  const zero2 = [0n, 0n];
  const zero4 = [0n, 0n, 0n, 0n];
  const junk = {
    proof: { a: { x: zero2, y: zero2 }, b: { x: zero4, y: zero4 }, c: { x: zero2, y: zero2 } },
    merkleRoot: await privacyPool.merkleRoot(),
    nullifiers: [ethers.zeroPadValue('0x01', 32)],
    commitments: [ethers.zeroPadValue('0x02', 32), ethers.zeroPadValue('0x03', 32)],
    boundParams: { treeNumber: 0, minGasPrice: 0, unshield: 0, chainID: chainId, adaptContract: ethers.ZeroAddress, adaptParams: ethers.ZeroHash, commitmentCiphertext: [] },
    unshieldPreimage: { npk: ethers.ZeroHash, token: { tokenType: 0, tokenAddress: ethers.ZeroAddress, tokenSubID: 0 }, value: 0 },
  };
  let junkAccepted = false;
  try {
    junkAccepted = await privacyPool.verify(junk as unknown as Parameters<typeof privacyPool.verify>[0]);
  } catch {
    junkAccepted = false;
  }
  if (junkAccepted) throw new Error('deployed pool accepted an all-zero proof — is it PrivacyPoolProofBypass?');
  console.log('✓ deployed pool rejects an all-zero proof (real verification on)');

  const artifacts: ArtifactSource = {
    resolve: async (shape: CircuitShape) => {
      const a = getArtifact(shape.nullifiers, shape.commitments);
      return { wasm: new Uint8Array(a.wasm), zkey: new Uint8Array(a.zkey), vkey: a.vkey };
    },
  };
  const sdk = await createArmadaSdk({
    pool: { chainId, poolAddress, deployBlock, usdcAddress, supportedShapes: SHAPES.map(([n, m]) => `${n}x${m}`) },
    rpc: { urls: [LOCAL ? 'http://localhost:8545' : (process.env.HUB_RPC as string)] },
    storage: new MemoryStorageAdapter(),
    prover: createSnarkjsProver(),
    artifacts,
  });
  // Broadcaster fee 0: the demo self-submits (no relayer), so no fee output is planned.
  const fee: FeeQuote = { schedule: { transfer: '0' }, broadcasterShieldedAddress: '', feesCacheId: 'e2e-bls', expiresAt: 0 };

  type Wallet = Awaited<ReturnType<typeof sdk.wallet.fromRootSecret>>;
  const balanceOf = async (w: Wallet): Promise<bigint> => {
    const entry = (await w.balances()).find((b) => b.tokenHash === usdcTokenHash);
    return entry ? entry.spendable + entry.pending : 0n;
  };
  const shieldNotes = async (to0zk: string, amounts: bigint[], from: Signer) => {
    const total = amounts.reduce((a, b) => a + b, 0n);
    const fromAddr = await from.getAddress();
    if (LOCAL) {
      await (await usdc.connect(funder).mint(fromAddr, total, nm.override())).wait();
    } else if ((await usdc.balanceOf(fromAddr)) < total) {
      throw new Error(`${fromAddr} needs ${fmt(total)} USDC on the hub (faucet.circle.com)`);
    }
    await (await usdc.connect(from).approve(poolAddress, total, nm.override())).wait();
    const requests = [];
    for (const amount of amounts) {
      requests.push((await buildShieldRequest({ shieldedAddress: to0zk, amount, tokenAddress: usdcAddress }, generateShieldPrivateKey())).shieldRequest);
    }
    await (await privacyPool.connect(from).shield(requests as unknown as Parameters<typeof privacyPool.shield>[0], ethers.ZeroAddress, nm.override())).wait();
  };
  const submit = async (w: Wallet, plan: Awaited<ReturnType<Wallet['planTransfer']>>, from: Signer) => {
    const t0 = Date.now();
    const handle = await w.prove(plan);
    const proveMs = Date.now() - t0;
    const calldata = handle.toTransactCalldata();
    const rcpt = await (await from.sendTransaction({ to: calldata.to, data: calldata.data, ...nm.override() })).wait();
    if (!rcpt || rcpt.status !== 1) throw new Error('transact reverted');
    return { proveMs, gasUsed: rcpt.gasUsed, calldataBytes: (calldata.data.length - 2) / 2, block: rcpt.blockNumber };
  };

  // ── Scenario: shield → 1x2 transfer → 2x2 transfer → unshield ──
  const aliceRoot = rootFor(1);
  const bobRoot = rootFor(2);
  const alice = await deriveKeyset(aliceRoot);
  const bob = await deriveKeyset(bobRoot);
  const aliceEvm = evmActor(2);
  const bobEvm = evmActor(3);

  console.log(`\n[1] Shield ${fmt(AMT.aliceShield)} USDC → Alice (SDK buildShieldRequest)`);
  await shieldNotes(alice.shieldedAddress, [AMT.aliceShield], aliceEvm);
  const aliceW = await sdk.wallet.fromRootSecret(aliceRoot, { creationBlock: deployBlock });
  const aliceShielded = await syncUntil(aliceW, () => balanceOf(aliceW), (v) => v > 0n, "Alice's shield");
  console.log(`  Alice shielded balance after fee: ${fmt(aliceShielded)} USDC`);
  if (aliceShielded <= 0n) throw new Error('shield not visible to Alice');

  console.log(`\n[2] Private transfer ${fmt(AMT.transfer)} USDC Alice → Bob`);
  const plan12 = await aliceW.planTransfer({ outputs: [{ to0zk: bob.shieldedAddress, amount: AMT.transfer }], fee });
  if (`${plan12.shape.nullifiers}x${plan12.shape.commitments}` !== '1x2') throw new Error(`expected 1x2, got ${plan12.shape.nullifiers}x${plan12.shape.commitments}`);
  const r12 = await submit(aliceW, plan12, aliceEvm);
  console.log(`  ✓ 1x2 transact mined (block ${r12.block}, gas ${r12.gasUsed}, prove ${r12.proveMs} ms)`);

  console.log('\n[3] Second note to Alice, then a transfer that needs both notes (2x2)');
  await shieldNotes(alice.shieldedAddress, [AMT.aliceSecond], aliceEvm);
  const aliceBal = await syncUntil(aliceW, () => balanceOf(aliceW), (v) => v > aliceShielded - AMT.transfer, "Alice's second note");
  const plan22 = await aliceW.planTransfer({ outputs: [{ to0zk: bob.shieldedAddress, amount: aliceBal - AMT.aliceKeep }], fee });
  if (`${plan22.shape.nullifiers}x${plan22.shape.commitments}` !== '2x2') throw new Error(`expected 2x2, got ${plan22.shape.nullifiers}x${plan22.shape.commitments}`);
  const r22 = await submit(aliceW, plan22, aliceEvm);
  console.log(`  ✓ 2x2 transact mined (block ${r22.block}, gas ${r22.gasUsed}, prove ${r22.proveMs} ms)`);

  console.log(`\n[4] Bob unshields ${fmt(AMT.unshield)} USDC to his EVM address`);
  const bobW = await sdk.wallet.fromRootSecret(bobRoot, { creationBlock: deployBlock });
  const bobBefore = await syncUntil(bobW, () => balanceOf(bobW), (v) => v === AMT.transfer + aliceBal - AMT.aliceKeep, "Bob's two incoming notes");
  const bobEvmAddr = (await bobEvm.getAddress()) as `0x${string}`;
  const planU = await bobW.planTransfer({ outputs: [], unshield: { recipient: bobEvmAddr, amount: AMT.unshield }, fee });
  const rU = await submit(bobW, planU, bobEvm);
  // Read the recipient's balance just before and at the unshield's block: load-balanced public RPCs can serve a
  // stale "latest", so an unpinned read may not yet see the transfer.
  const evmBefore = await usdc.balanceOf(bobEvmAddr, { blockTag: rU.block - 1 });
  const evmAfter = await usdc.balanceOf(bobEvmAddr, { blockTag: rU.block });
  console.log(`  ✓ unshield ${planU.shape.nullifiers}x${planU.shape.commitments} mined (gas ${rU.gasUsed}); Bob EVM USDC +${fmt(evmAfter - evmBefore)}`);
  if (evmAfter - evmBefore !== AMT.unshield) throw new Error('unshield amount did not arrive');
  const bobFinal = await syncUntil(bobW, () => balanceOf(bobW), (v) => v === bobBefore - AMT.unshield, "Bob's unshield change");
  const aliceFinal = await syncUntil(aliceW, () => balanceOf(aliceW), (v) => v === AMT.aliceKeep, "Alice's change");
  console.log(`  Balances: Alice ${fmt(aliceFinal)}  Bob ${fmt(bobFinal)} (Bob before unshield ${fmt(bobBefore)})`);
  if (bobFinal !== bobBefore - AMT.unshield) throw new Error('Bob shielded balance mismatch after unshield');
  if (aliceFinal !== AMT.aliceKeep) throw new Error(`Alice should hold ${fmt(AMT.aliceKeep)} USDC change, has ${fmt(aliceFinal)}`);

  // ── Yield: lendAndShield (USDC → shielded vault shares) and redeemAndShield (shares → USDC, with a fee note) ──
  const yieldDeployment = loadDeployment(`yield-hub${SUFFIX}.json`);
  if (!yieldDeployment) throw new Error('yield-hub.json not found — run `npm run setup` first');
  const adapter = await ethers.getContractAt('ArmadaYieldAdapter', yieldDeployment.contracts.armadaYieldAdapter);
  const adapterAddress = (await adapter.getAddress()) as `0x${string}`;
  const shareToken = (await adapter.shareToken()) as `0x${string}`;
  const shareTokenHash = getTokenDataHash(getTokenDataERC20(shareToken));
  const tokenBalance = async (w: Wallet, tokenHash: string): Promise<bigint> => {
    const entry = (await w.balances()).find((b) => b.tokenHash === tokenHash);
    return entry ? entry.spendable + entry.pending : 0n;
  };
  /** A re-shield destination note for the adapter to shield into: npk + ciphertext (value is set on-chain). */
  const destination = async (to0zk: string, tokenAddress: `0x${string}`) => {
    const { shieldRequest } = await buildShieldRequest({ shieldedAddress: to0zk, amount: ONE_USDC, tokenAddress }, generateShieldPrivateKey());
    const sr = shieldRequest as unknown as { preimage: { npk: string }; ciphertext: { encryptedBundle: [string, string, string]; shieldKey: string } };
    return { npk: BigInt(sr.preimage.npk), shieldCiphertext: sr.ciphertext };
  };

  const carolRoot = rootFor(3);
  const carol = await deriveKeyset(carolRoot);
  const carolEvm = evmActor(4);
  const relayerKeys = await deriveKeyset(rootFor(4));

  console.log(`\n[5] Yield lend: Carol deposits ${fmt(AMT.lend)} USDC from her shielded balance into the vault (lendAndShield)`);
  await shieldNotes(carol.shieldedAddress, [AMT.carolShield], carolEvm);
  const carolW = await sdk.wallet.fromRootSecret(carolRoot, { creationBlock: deployBlock });
  const carolUsdcBefore = await syncUntil(carolW, () => tokenBalance(carolW, usdcTokenHash), (v) => v > 0n, "Carol's shield");
  const lendDest = await destination(carol.shieldedAddress, shareToken);
  const lendAmount = AMT.lend;
  const lendPlan = await carolW.planTransfer({
    outputs: [],
    unshield: {
      recipient: adapterAddress,
      amount: lendAmount,
      adaptContract: adapterAddress,
      adaptParams: encodeYieldDepositBinding(lendDest.npk, lendDest.shieldCiphertext.encryptedBundle, lendDest.shieldCiphertext.shieldKey),
    },
    fee,
  });
  let t0 = Date.now();
  const lendHandle = await carolW.prove(lendPlan);
  const lendProveMs = Date.now() - t0;
  const lendCall = buildLendAndShieldCalldata(lendHandle.toTransactionData(), { adapterAddress, ...lendDest });
  const lendRcpt = await (await carolEvm.sendTransaction({ to: lendCall.to, data: lendCall.data, ...nm.override() })).wait();
  if (!lendRcpt || lendRcpt.status !== 1) throw new Error('lendAndShield reverted');
  const carolShares = await syncUntil(carolW, () => tokenBalance(carolW, shareTokenHash), (v) => v > 0n, "Carol's share note");
  const carolUsdcAfterLend = await tokenBalance(carolW, usdcTokenHash);
  console.log(`  ✓ lendAndShield ${lendPlan.shape.nullifiers}x${lendPlan.shape.commitments} mined (gas ${lendRcpt.gasUsed}, prove ${lendProveMs} ms)`);
  console.log(`    Carol shielded: ${fmt(carolUsdcAfterLend)} USDC (was ${fmt(carolUsdcBefore)}), ${fmt(carolShares)} ayUSDC shares`);
  if (carolUsdcBefore - carolUsdcAfterLend !== lendAmount) throw new Error('lend did not spend exactly the lend amount');
  // The shielded share note must equal the shares the adapter minted and re-shielded (its LendAndShield event).
  // Note: the vault's FIRST deposit permanently locks 1 ayUSDC (#365, first-depositor inflation defence), so a
  // first lend of 3 USDC yields 2 shares; the check therefore uses the event, not a fixed 1:1 expectation.
  const lendEvent = lendRcpt.logs.map((l) => { try { return adapter.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'LendAndShield');
  if (!lendEvent) throw new Error('no LendAndShield event');
  const mintedShares = lendEvent.args[2] as bigint;
  if (carolShares !== mintedShares) throw new Error(`share note ${carolShares} != minted shares ${mintedShares}`);

  console.log('\n[6] Yield redeem: Carol redeems all shares (redeemAndShield) with a 0.01 USDC fee note to a relayer');
  const redeemDest = await destination(carol.shieldedAddress, usdcAddress);
  const feeDest = await destination(relayerKeys.shieldedAddress, usdcAddress);
  const feeAmount = 10_000n; // 0.01 USDC, shielded to the relayer's note by the adapter (contract-side fee)
  const redeemPlan = await carolW.planTransfer({
    outputs: [],
    tokenAddress: shareToken,
    unshield: {
      recipient: adapterAddress,
      amount: carolShares,
      adaptContract: adapterAddress,
      adaptParams: encodeYieldRedeemBinding(
        redeemDest.npk, redeemDest.shieldCiphertext.encryptedBundle, redeemDest.shieldCiphertext.shieldKey,
        feeDest.npk, feeDest.shieldCiphertext.encryptedBundle, feeDest.shieldCiphertext.shieldKey, feeAmount,
      ),
    },
    fee,
  });
  t0 = Date.now();
  const redeemHandle = await carolW.prove(redeemPlan);
  const redeemProveMs = Date.now() - t0;
  const redeemCall = buildRedeemAndShieldCalldata(redeemHandle.toTransactionData(), {
    adapterAddress,
    npk: redeemDest.npk,
    shieldCiphertext: redeemDest.shieldCiphertext,
    feeNpk: feeDest.npk,
    feeShieldCiphertext: feeDest.shieldCiphertext,
    feeAmount,
  });
  const redeemRcpt = await (await carolEvm.sendTransaction({ to: redeemCall.to, data: redeemCall.data, ...nm.override() })).wait();
  if (!redeemRcpt || redeemRcpt.status !== 1) throw new Error('redeemAndShield reverted');
  const carolSharesFinal = await syncUntil(carolW, () => tokenBalance(carolW, shareTokenHash), (v) => v === 0n, "Carol's redeem");
  const carolUsdcFinal = await tokenBalance(carolW, usdcTokenHash);
  const relayerW = await sdk.wallet.fromRootSecret(rootFor(4), { creationBlock: deployBlock });
  const relayerFee = await syncUntil(relayerW, () => tokenBalance(relayerW, usdcTokenHash), (v) => v > 0n, "relayer fee note");
  const proceeds = carolUsdcFinal - carolUsdcAfterLend;
  console.log(`  ✓ redeemAndShield ${redeemPlan.shape.nullifiers}x${redeemPlan.shape.commitments} mined (gas ${redeemRcpt.gasUsed}, prove ${redeemProveMs} ms)`);
  console.log(`    Carol shielded: ${fmt(carolUsdcFinal)} USDC (+${fmt(proceeds)} net of fee), ${fmt(carolSharesFinal)} shares; relayer fee note ${fmt(relayerFee)} USDC`);
  if (carolSharesFinal !== 0n) throw new Error('shares not fully redeemed');
  if (relayerFee !== feeAmount) throw new Error(`relayer fee note ${relayerFee} != ${feeAmount}`);
  // Carol's re-shielded proceeds plus the relayer's fee note must equal the assets the vault paid out.
  const redeemEvent = redeemRcpt.logs.map((l) => { try { return adapter.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'RedeemAndShield');
  if (!redeemEvent) throw new Error('no RedeemAndShield event');
  const redeemedAssets = redeemEvent.args[2] as bigint;
  if (proceeds + feeAmount !== redeemedAssets) throw new Error(`proceeds ${proceeds} + fee ${feeAmount} != redeemed assets ${redeemedAssets}`);
  console.log(`    vault: ${fmt(lendAmount)} USDC → ${fmt(mintedShares)} shares → ${fmt(redeemedAssets)} USDC (first deposit locks 1 ayUSDC, #365)`);

  if (process.env.E2E_BLS_SKIP_SHAPES === '1') {
    console.log('\nE2E_BLS_SKIP_SHAPES=1: skipping the 19-shape sweep.');
  } else {
    // ── Every shape: a fresh wallet holding exactly N notes spends all of it to M recipients (no change). ──
    console.log(`\n[7] One real proof per circuit shape (${SWEEP.length}), each verified on-chain`);
    const rows: string[] = [];
    let tag = 10;
    for (const [n, m] of SWEEP) {
      const root = rootFor(tag++);
      const owner = await deriveKeyset(root);
      const evm = evmActor(10 + (tag % 150));
      await shieldNotes(owner.shieldedAddress, Array.from({ length: n }, () => AMT.shapeNote), evm);
      const w = await sdk.wallet.fromRootSecret(root, { creationBlock: deployBlock });
      // Wait for all N notes (each ≥ 99% of the note after the shield fee).
      const total = await syncUntil(w, () => balanceOf(w), (v) => v >= (BigInt(n) * AMT.shapeNote * 99n) / 100n, `${n} notes for ${n}x${m}`);
      const recipients = await Promise.all(Array.from({ length: m }, (_, j) => deriveKeyset(rootFor(200 + j))));
      const share = total / BigInt(m);
      const outputs = recipients.map((r, j) => ({ to0zk: r.shieldedAddress, amount: j < m - 1 ? share : total - share * BigInt(m - 1) }));
      const plan = await w.planTransfer({ outputs, fee });
      const got = `${plan.shape.nullifiers}x${plan.shape.commitments}`;
      if (got !== `${n}x${m}`) throw new Error(`shape ${n}x${m}: planner chose ${got}`);
      const r = await submit(w, plan, evm);
      rows.push(`${n}x${m}\t${r.proveMs}\t${r.gasUsed}\t${r.calldataBytes}`);
      console.log(`  ✓ ${n}x${m}: prove ${r.proveMs} ms, gas ${r.gasUsed}, calldata ${r.calldataBytes} B`);
    }
    console.log('\nshape\tprove_ms\tgas_used\tcalldata_bytes');
    for (const row of rows) console.log(row);
  }

  console.log('\n' + '─'.repeat(64));
  console.log('  ✓ BLS12-381 E2E PASS — every proof generated by @armada/sdk and verified on-chain');
  console.log('─'.repeat(64));
  await sdk.close();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
