// ABOUTME: BLS12-381 demo end-to-end (#674): shield, private transfers (1x2, 2x2), unshield, yield lend + redeem, then one
// ABOUTME: real proof per circuit shape (all 19), each verified on-chain by the EIP-2537 verifier. Uses only @armada/sdk.
/**
 * Prerequisites (local):
 *   npm run chains                                   # terminal 1
 *   source config/local.env && npm run setup         # terminal 2 (circuits from ../armada-circuits/build)
 *   npx hardhat run scripts/capture/e2e-bls.ts --network hub
 *
 * Optional: E2E_BLS_SKIP_SHAPES=1 runs only the shield / transfer / unshield / yield scenarios.
 * Writes a per-shape table (prove time, gas, calldata size) to stdout for the M7 benchmarks.
 */

import { ethers } from 'hardhat';
import type { Signer } from 'ethers';
import { loadDeployment } from '../deploy-utils';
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
const fmt = (v: bigint): string => ethers.formatUnits(v, 6);
const rootFor = (tag: number): Uint8Array => {
  const r = new Uint8Array(32);
  r[0] = 0xb1;
  r[1] = 0x5;
  r[31] = tag;
  return r;
};

async function main() {
  console.log('='.repeat(64));
  console.log('  BLS12-381 demo end-to-end (#674): real Groth16/BLS12-381 proofs on-chain');
  console.log('='.repeat(64));
  await initPoseidonPromise;

  const deployments = loadDeployment('privacy-pool-hub.json');
  if (!deployments) throw new Error('privacy-pool-hub.json not found — run `npm run setup` first');
  const chainId: number = deployments.chainId;
  const deployBlock: number = deployments.deployBlock ?? 0;
  const signers = await ethers.getSigners();
  const funder = signers[0]; // deployer: the MockUSDCV2 minter

  const privacyPool = await ethers.getContractAt('PrivacyPool', deployments.contracts.privacyPool);
  const poolAddress = (await privacyPool.getAddress()) as `0x${string}`;
  const usdc = await ethers.getContractAt('MockUSDCV2', deployments.cctp.usdc);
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
    rpc: { urls: ['http://localhost:8545'] },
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
    await (await usdc.connect(funder).mint(fromAddr, total)).wait();
    await (await usdc.connect(from).approve(poolAddress, total)).wait();
    const requests = [];
    for (const amount of amounts) {
      requests.push((await buildShieldRequest({ shieldedAddress: to0zk, amount, tokenAddress: usdcAddress }, generateShieldPrivateKey())).shieldRequest);
    }
    await (await privacyPool.connect(from).shield(requests as unknown as Parameters<typeof privacyPool.shield>[0], ethers.ZeroAddress)).wait();
  };
  const submit = async (w: Wallet, plan: Awaited<ReturnType<Wallet['planTransfer']>>, from: Signer) => {
    const t0 = Date.now();
    const handle = await w.prove(plan);
    const proveMs = Date.now() - t0;
    const calldata = handle.toTransactCalldata();
    const rcpt = await (await from.sendTransaction({ to: calldata.to, data: calldata.data })).wait();
    if (!rcpt || rcpt.status !== 1) throw new Error('transact reverted');
    return { proveMs, gasUsed: rcpt.gasUsed, calldataBytes: (calldata.data.length - 2) / 2, block: rcpt.blockNumber };
  };

  // ── Scenario: shield → 1x2 transfer → 2x2 transfer → unshield ──
  const aliceRoot = rootFor(1);
  const bobRoot = rootFor(2);
  const alice = await deriveKeyset(aliceRoot);
  const bob = await deriveKeyset(bobRoot);
  const aliceEvm = signers[2];
  const bobEvm = signers[3];

  console.log('\n[1] Shield 10 USDC → Alice (SDK buildShieldRequest)');
  await shieldNotes(alice.shieldedAddress, [10n * ONE_USDC], aliceEvm);
  const aliceW = await sdk.wallet.fromRootSecret(aliceRoot, { creationBlock: deployBlock });
  await aliceW.sync();
  const aliceShielded = await balanceOf(aliceW);
  console.log(`  Alice shielded balance after fee: ${fmt(aliceShielded)} USDC`);
  if (aliceShielded <= 0n) throw new Error('shield not visible to Alice');

  console.log('\n[2] Private transfer 3 USDC Alice → Bob');
  const plan12 = await aliceW.planTransfer({ outputs: [{ to0zk: bob.shieldedAddress, amount: 3n * ONE_USDC }], fee });
  if (`${plan12.shape.nullifiers}x${plan12.shape.commitments}` !== '1x2') throw new Error(`expected 1x2, got ${plan12.shape.nullifiers}x${plan12.shape.commitments}`);
  const r12 = await submit(aliceW, plan12, aliceEvm);
  console.log(`  ✓ 1x2 transact mined (block ${r12.block}, gas ${r12.gasUsed}, prove ${r12.proveMs} ms)`);

  console.log('\n[3] Second note to Alice, then a transfer that needs both notes (2x2)');
  await shieldNotes(alice.shieldedAddress, [5n * ONE_USDC], aliceEvm);
  await aliceW.sync();
  const aliceBal = await balanceOf(aliceW);
  const plan22 = await aliceW.planTransfer({ outputs: [{ to0zk: bob.shieldedAddress, amount: aliceBal - ONE_USDC }], fee });
  if (`${plan22.shape.nullifiers}x${plan22.shape.commitments}` !== '2x2') throw new Error(`expected 2x2, got ${plan22.shape.nullifiers}x${plan22.shape.commitments}`);
  const r22 = await submit(aliceW, plan22, aliceEvm);
  console.log(`  ✓ 2x2 transact mined (block ${r22.block}, gas ${r22.gasUsed}, prove ${r22.proveMs} ms)`);

  console.log('\n[4] Bob unshields 2 USDC to his EVM address');
  const bobW = await sdk.wallet.fromRootSecret(bobRoot, { creationBlock: deployBlock });
  await bobW.sync();
  const bobBefore = await balanceOf(bobW);
  const bobEvmAddr = (await bobEvm.getAddress()) as `0x${string}`;
  const evmBefore = await usdc.balanceOf(bobEvmAddr);
  const planU = await bobW.planTransfer({ outputs: [], unshield: { recipient: bobEvmAddr, amount: 2n * ONE_USDC }, fee });
  const rU = await submit(bobW, planU, bobEvm);
  const evmAfter = await usdc.balanceOf(bobEvmAddr);
  console.log(`  ✓ unshield ${planU.shape.nullifiers}x${planU.shape.commitments} mined (gas ${rU.gasUsed}); Bob EVM USDC +${fmt(evmAfter - evmBefore)}`);
  if (evmAfter - evmBefore !== 2n * ONE_USDC) throw new Error('unshield amount did not arrive');
  await bobW.sync();
  await aliceW.sync();
  const aliceFinal = await balanceOf(aliceW);
  const bobFinal = await balanceOf(bobW);
  console.log(`  Balances: Alice ${fmt(aliceFinal)}  Bob ${fmt(bobFinal)} (Bob before unshield ${fmt(bobBefore)})`);
  if (bobFinal !== bobBefore - 2n * ONE_USDC) throw new Error('Bob shielded balance mismatch after unshield');
  if (aliceFinal !== ONE_USDC) throw new Error(`Alice should hold 1 USDC change, has ${fmt(aliceFinal)}`);

  // ── Yield: lendAndShield (USDC → shielded vault shares) and redeemAndShield (shares → USDC, with a fee note) ──
  const yieldDeployment = loadDeployment('yield-hub.json');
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
  const carolEvm = signers[4];
  const relayerKeys = await deriveKeyset(rootFor(4));

  console.log('\n[5] Yield lend: Carol deposits 3 USDC from her shielded balance into the vault (lendAndShield)');
  await shieldNotes(carol.shieldedAddress, [5n * ONE_USDC], carolEvm);
  const carolW = await sdk.wallet.fromRootSecret(carolRoot, { creationBlock: deployBlock });
  await carolW.sync();
  const carolUsdcBefore = await tokenBalance(carolW, usdcTokenHash);
  const lendDest = await destination(carol.shieldedAddress, shareToken);
  const lendAmount = 3n * ONE_USDC;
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
  const lendRcpt = await (await carolEvm.sendTransaction({ to: lendCall.to, data: lendCall.data })).wait();
  if (!lendRcpt || lendRcpt.status !== 1) throw new Error('lendAndShield reverted');
  await carolW.sync();
  const carolShares = await tokenBalance(carolW, shareTokenHash);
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
  const redeemRcpt = await (await carolEvm.sendTransaction({ to: redeemCall.to, data: redeemCall.data })).wait();
  if (!redeemRcpt || redeemRcpt.status !== 1) throw new Error('redeemAndShield reverted');
  await carolW.sync();
  const relayerW = await sdk.wallet.fromRootSecret(rootFor(4), { creationBlock: deployBlock });
  await relayerW.sync();
  const carolUsdcFinal = await tokenBalance(carolW, usdcTokenHash);
  const carolSharesFinal = await tokenBalance(carolW, shareTokenHash);
  const relayerFee = await tokenBalance(relayerW, usdcTokenHash);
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
    console.log('\n[7] One real proof per circuit shape (19), each verified on-chain');
    const rows: string[] = [];
    let tag = 10;
    for (const [n, m] of SHAPES) {
      const root = rootFor(tag++);
      const owner = await deriveKeyset(root);
      const evm = signers[10 + (tag % 150)];
      await shieldNotes(owner.shieldedAddress, Array.from({ length: n }, () => ONE_USDC), evm);
      const w = await sdk.wallet.fromRootSecret(root, { creationBlock: deployBlock });
      await w.sync();
      const total = await balanceOf(w);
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
