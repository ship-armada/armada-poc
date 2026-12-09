// ABOUTME: BLS12-381 demo cross-chain e2e (#674 S1): client → hub shield via CCTP + relayer, then a hub → client
// ABOUTME: cross-chain unshield with a real BLS12-381 proof binding the CCTP destination. Uses only @armada/sdk.
/**
 * Prerequisites (local):
 *   npm run chains                                   # terminal 1
 *   source config/local.env && npm run setup         # terminal 2
 *   source config/local.env && npm run armada-relayer   # terminal 3 (CCTP_MODE=mock)
 *   npx hardhat run scripts/capture/e2e-bls-xchain.ts --network hub
 *
 * Sepolia: same flow against the `-sepolia` manifests with CCTP_MODE=real (Iris attestation) and a
 * deployer funded with USDC on the client chain.
 */

import { ethers } from 'hardhat';
import { getNetworkConfig, isLocal } from '../../config/networks';
import { getChainById, getRpcUrl } from '../../lib/sdk/chain-config';
import { createNonceManager, loadDeployment } from '../deploy-utils';
import { getArtifact } from '../../lib/sdk/armada-artifacts';
import {
  createArmadaSdk,
  createSnarkjsProver,
  MemoryStorageAdapter,
  deriveKeyset,
  buildShieldRequest,
  generateShieldPrivateKey,
  buildAtomicCrossChainUnshieldCalldata,
  encodeCctpBinding,
} from '@armada/sdk';
import type { ArtifactSource, CircuitShape, FeeQuote } from '@armada/sdk';
import { getTokenDataERC20, getTokenDataHash, initPoseidonPromise } from '@armada/sdk/core';

const FINALITY_FAST = 1000;
const CLIENT_USDC_ABI = [
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
];
const CLIENT_POOL_ABI = [
  'function crossChainShield(uint256 amount, uint256 maxFee, uint32 minFinalityThreshold, bytes32 npk, bytes32[3] encryptedBundle, bytes32 shieldKey, address integrator) external returns (uint64)',
];
const fmt = (v: bigint): string => ethers.formatUnits(v, 6);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

async function main() {
  console.log('='.repeat(64));
  console.log('  BLS12-381 demo cross-chain e2e (#674 S1): CCTP + relayer, real proofs');
  console.log('='.repeat(64));
  await initPoseidonPromise;

  const config = getNetworkConfig();
  const local = isLocal();
  const suffix = local ? '' : `-${config.env}`;
  const hub = loadDeployment(`privacy-pool-hub${suffix}.json`);
  const client = loadDeployment(`privacy-pool-client1${suffix}.json`);
  if (!hub || !client) throw new Error('hub/client manifests not found — run `npm run setup` first');
  const destinationDomain = config.clients[0].cctpDomain;
  const deliveryTimeoutMs = local ? 180_000 : 900_000;

  const privacyPool = await ethers.getContractAt('PrivacyPool', hub.contracts.privacyPool);
  const poolAddress = (await privacyPool.getAddress()) as `0x${string}`;
  const hubUsdcAddress = hub.cctp.usdc as `0x${string}`;
  const usdcTokenHash = getTokenDataHash(getTokenDataERC20(hubUsdcAddress));

  const clientProvider = new ethers.JsonRpcProvider(local ? getRpcUrl(getChainById(client.chainId)!) : config.clients[0].rpc);
  const clientSigner = new ethers.Wallet(config.deployerPrivateKey, clientProvider);
  const clientUsdc = new ethers.Contract(client.cctp.usdc, CLIENT_USDC_ABI, clientSigner);
  const clientPoolAddress: string = client.contracts.privacyPoolClient;
  const clientPool = new ethers.Contract(clientPoolAddress, CLIENT_POOL_ABI, clientSigner);
  console.log(`Hub chain ${hub.chainId} ⇄ client chain ${client.chainId} (CCTP domain ${destinationDomain})`);

  const artifacts: ArtifactSource = {
    resolve: async (shape: CircuitShape) => {
      const a = getArtifact(shape.nullifiers, shape.commitments);
      return { wasm: new Uint8Array(a.wasm), zkey: new Uint8Array(a.zkey), vkey: a.vkey };
    },
  };
  const sdk = await createArmadaSdk({
    pool: { chainId: hub.chainId, poolAddress, deployBlock: hub.deployBlock ?? 0, usdcAddress: hubUsdcAddress },
    rpc: { urls: [local ? 'http://localhost:8545' : config.hub.rpc] },
    storage: new MemoryStorageAdapter(),
    prover: createSnarkjsProver(),
    artifacts,
  });
  const fee: FeeQuote = { schedule: { transfer: '0' }, broadcasterShieldedAddress: '', feesCacheId: 'e2e-bls-xchain', expiresAt: 0 };

  const daveRoot = new Uint8Array(32);
  daveRoot[0] = 0xb1;
  daveRoot[31] = 0xd0 + (Date.now() % 16); // fresh identity per run on a long-lived chain
  const dave = await deriveKeyset(daveRoot);
  const daveW = await sdk.wallet.fromRootSecret(daveRoot, { creationBlock: hub.deployBlock ?? 0 });
  const balanceOf = async (): Promise<bigint> => {
    await syncWithRetry(daveW);
    const e = (await daveW.balances()).find((b) => b.tokenHash === usdcTokenHash);
    return e ? e.spendable + e.pending : 0n;
  };

  // ── [1] Cross-chain shield: client chain → hub (CCTP burn on the client, relayer delivers, hook shields) ──
  const shieldAmount = ethers.parseUnits('5', 6);
  const shieldMaxFee = local ? 0n : (shieldAmount * 10n) / 10_000n;
  console.log(`\n[1] crossChainShield ${fmt(shieldAmount)} USDC on the client → Dave's hub 0zk`);
  const { shieldRequest } = await buildShieldRequest({ shieldedAddress: dave.shieldedAddress, amount: shieldAmount, tokenAddress: hubUsdcAddress }, generateShieldPrivateKey());
  const sr = shieldRequest as unknown as { preimage: { npk: string }; ciphertext: { encryptedBundle: [string, string, string]; shieldKey: string } };
  // Explicit client-chain nonces (public testnet RPCs track nonces inconsistently across backends).
  let clientNonce = await clientSigner.getNonce('pending');
  if (local) await (await clientUsdc.mint(clientSigner.address, shieldAmount, { nonce: clientNonce++ })).wait();
  await (await clientUsdc.approve(clientPoolAddress, shieldAmount, { nonce: clientNonce++ })).wait();
  const shieldTx = await clientPool.crossChainShield(
    shieldAmount, shieldMaxFee, FINALITY_FAST, sr.preimage.npk, sr.ciphertext.encryptedBundle, sr.ciphertext.shieldKey, ethers.ZeroAddress,
    { nonce: clientNonce++ },
  );
  console.log(`  ✓ client burn tx ${(await shieldTx.wait())!.hash}`);
  const t0 = Date.now();
  let shielded = 0n;
  while (Date.now() - t0 < deliveryTimeoutMs) {
    shielded = await balanceOf();
    if (shielded > 0n) break;
    await sleep(3000);
  }
  if (shielded === 0n) throw new Error('cross-chain shield not delivered — is the relayer running (npm run armada-relayer)?');
  console.log(`  ✓ delivered to the hub after ${Math.round((Date.now() - t0) / 1000)} s; Dave's shielded balance ${fmt(shielded)} USDC (after fees)`);

  // ── [2] Cross-chain unshield: hub → client (real proof binds finalRecipient, domain and maxFee) ──
  const unshieldAmount = ethers.parseUnits('2', 6);
  const unshieldMaxFee = local ? 0n : (unshieldAmount * 10n) / 10_000n;
  const finalRecipient = ethers.Wallet.createRandom().address as `0x${string}`;
  console.log(`\n[2] atomicCrossChainUnshield ${fmt(unshieldAmount)} USDC → ${finalRecipient} on the client chain`);
  const plan = await daveW.planTransfer({
    outputs: [],
    unshield: { recipient: poolAddress, amount: unshieldAmount, adaptParams: encodeCctpBinding(finalRecipient, destinationDomain, unshieldMaxFee) as `0x${string}` },
    fee,
  });
  const p0 = Date.now();
  const handle = await daveW.prove(plan);
  const proveMs = Date.now() - p0;
  const call = buildAtomicCrossChainUnshieldCalldata(handle.toTransactionData(), {
    poolAddress,
    destinationDomain,
    finalRecipient,
    maxFee: unshieldMaxFee,
    uniqueNonce: BigInt(ethers.hexlify(ethers.randomBytes(32))),
  });
  const [hubSigner] = await ethers.getSigners();
  const hubNm = await createNonceManager(hubSigner);
  const rcpt = await (await hubSigner.sendTransaction({ to: call.to, data: call.data, ...hubNm.override() })).wait();
  if (!rcpt || rcpt.status !== 1) throw new Error('atomicCrossChainUnshield reverted');
  console.log(`  ✓ hub tx mined: shape ${plan.shape.nullifiers}x${plan.shape.commitments}, gas ${rcpt.gasUsed}, prove ${proveMs} ms`);
  const u0 = Date.now();
  let delivered = 0n;
  while (Date.now() - u0 < deliveryTimeoutMs) {
    delivered = await clientUsdc.balanceOf(finalRecipient);
    if (delivered >= unshieldAmount - unshieldMaxFee) break;
    await sleep(3000);
  }
  if (delivered < unshieldAmount - unshieldMaxFee) throw new Error('cross-chain unshield not delivered to the client chain');
  console.log(`  ✓ ${fmt(delivered)} USDC arrived at the recipient on the client chain after ${Math.round((Date.now() - u0) / 1000)} s`);
  const after = await balanceOf();
  if (after !== shielded - unshieldAmount) throw new Error(`Dave's shielded balance ${after} != ${shielded - unshieldAmount}`);

  console.log('\n' + '─'.repeat(64));
  console.log('  ✓ BLS12-381 CROSS-CHAIN E2E PASS — client→hub shield and hub→client unshield delivered via CCTP');
  console.log('─'.repeat(64));
  await sdk.close();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
