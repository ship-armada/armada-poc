/**
 * SDK Engine Initialization
 *
 * Sets up RailgunEngine with:
 * - LevelDB storage for wallet data
 * - Artifact loading using test artifacts (for local devnet)
 * - Stub implementations for quick sync (not needed for local devnet)
 */

import {
  RailgunEngine,
  ArtifactGetter,
  TXIDVersion,
  AccumulatedEvents,
  QuickSyncEvents,
  QuickSyncRailgunTransactionsV2,
  MerklerootValidator,
  GetLatestValidatedRailgunTxid,
  PollingJsonRpcProvider,
} from '@railgun-community/engine';
import {
  Artifact,
  assertArtifactExists,
  Chain,
  isDefined,
} from '@railgun-community/shared-models';
// @ts-ignore - leveldown types
import leveldown from 'leveldown';
import * as path from 'path';
import * as fs from 'fs';

// Armada's own circuit artifacts (replaces unlicensed railgun-circuit-test-artifacts)
import { getArtifact } from './armada-artifacts';

// ============ Storage Configuration ============

const DATA_DIR = path.join(__dirname, '../../data');
const DEFAULT_DB_PATH = path.join(DATA_DIR, 'railgun-db');

// Ensure default data directory exists. Callers that pass a custom dbPath own their own
// directory existence — see initializeEngine's `dbPath` parameter.
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ============ Engine Instance ============

let engine: RailgunEngine | undefined;

/**
 * Get the initialized engine instance
 */
export function getEngine(): RailgunEngine {
  if (!engine) {
    throw new Error('Engine not initialized. Call initializeEngine() first.');
  }
  return engine;
}

/**
 * Check if engine is initialized
 */
export function hasEngine(): boolean {
  return isDefined(engine);
}

// ============ Artifact Getter ============

/**
 * Artifact cache to avoid reloading
 */
const artifactCache: Map<string, Artifact> = new Map();

/**
 * Get artifacts for circuit with given nullifiers and commitments
 * Uses Armada's own compiled circuits (armada-circuits/build/)
 */
async function getArtifacts(inputs: {
  nullifiers: bigint[];
  commitmentsOut: bigint[];
}): Promise<Artifact> {
  const nullifiers = inputs.nullifiers.length;
  const commitments = inputs.commitmentsOut.length;

  const key = `${nullifiers}x${commitments}`;

  // Check cache first
  const cached = artifactCache.get(key);
  if (cached) {
    return cached;
  }

  console.log(`Loading artifacts for circuit ${key}...`);

  try {
    // Get from test artifacts package
    const testArtifact = getArtifact(nullifiers, commitments);

    const artifact: Artifact = {
      wasm: testArtifact.wasm,
      zkey: testArtifact.zkey,
      vkey: testArtifact.vkey,
      dat: undefined, // Not needed for our circuits
    };

    artifactCache.set(key, artifact);
    return artifact;
  } catch (error) {
    throw new Error(
      `Failed to load Armada artifacts for ${key}. ` +
        `Run scripts/fetch-circuits.sh to install the pinned release. Error: ${error}`
    );
  }
}

/**
 * Get artifacts for POI (Proof of Innocence)
 * Not used in our POC, but required by the interface
 */
async function getArtifactsPOI(
  maxInputs: number,
  maxOutputs: number
): Promise<Artifact> {
  // POI not used in local devnet
  throw new Error('POI artifacts not available in local devnet');
}

/**
 * Artifact getter implementation for local devnet
 */
const artifactGetter: ArtifactGetter = {
  assertArtifactExists,
  getArtifacts,
  getArtifactsPOI,
};

// ============ Quick Sync Stubs ============

/**
 * Quick sync for commitment events - stub for local devnet
 * In production, this would fetch historical events from a graph node
 */
const quickSyncEvents: QuickSyncEvents = async (
  txidVersion: TXIDVersion,
  chain: Chain,
  startingBlock: number
): Promise<AccumulatedEvents> => {
  // Local devnet doesn't need quick sync - we scan from block 0
  return {
    commitmentEvents: [],
    unshieldEvents: [],
    nullifierEvents: [],
  };
};

/**
 * Quick sync for Railgun transactions V2 - stub for local devnet
 */
const quickSyncRailgunTransactionsV2: QuickSyncRailgunTransactionsV2 = async (
  chain: Chain,
  latestGraphID: string | undefined
): Promise<any[]> => {
  // Not used in local devnet
  return [];
};

/**
 * Merkleroot validation - always valid for local devnet
 */
const validateRailgunTxidMerkleroot: MerklerootValidator = async (
  txidVersion: TXIDVersion,
  chain: Chain,
  tree: number,
  index: number,
  merkleroot: string
): Promise<boolean> => {
  // In local devnet, we trust all merkleroots
  return true;
};

/**
 * Get latest validated Railgun txid - stub for local devnet
 */
const getLatestValidatedRailgunTxid: GetLatestValidatedRailgunTxid = async (
  txidVersion: TXIDVersion,
  chain: Chain
): Promise<{
  txidIndex: number | undefined;
  merkleroot: string | undefined;
}> => {
  // Not used in local devnet
  return {
    txidIndex: undefined,
    merkleroot: undefined,
  };
};

// ============ Engine Initialization ============

/**
 * Debug logger for engine events
 */
const engineDebugger = {
  log: (msg: string) => {
    if (process.env.DEBUG_ENGINE) {
      console.log(`[Engine] ${msg}`);
    }
  },
  error: (error: Error) => {
    console.error(`[Engine Error] ${error.message}`);
    // The engine wraps the underlying failure (e.g. the real getLogs RPC error) in `cause`;
    // print it so scan/RPC failures are diagnosable rather than the generic wrapper message.
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause !== undefined) {
      console.error('[Engine Error]   ↳ cause:', cause instanceof Error ? cause.message : cause);
    }
  },
  verboseScanLogging: false,
};

/**
 * Initialize the Railgun Engine for local devnet
 *
 * @param walletSource - Name for wallet source (max 16 chars, lowercase)
 * @param dbPath - Optional override for the LevelDB path. Defaults to `<repo>/data/railgun-db`.
 *                 Callers should pass an explicit path when they need lifecycle isolation from
 *                 the default (e.g. the relayer keeps its DB under `relayer/state/railgun-db/`
 *                 so test runs and a long-running relayer don't compete for the same LevelDB
 *                 single-process lock). The caller owns creating the directory if needed.
 * @returns Initialized RailgunEngine instance
 */
/**
 * BLS12-381 demo branch (#674): the stock Railgun engine is disabled. Typed as `boolean` (not the literal
 * `false`) so the original initialisation below stays type-checked; there is deliberately no env override.
 */
const STOCK_ENGINE_ENABLED: boolean = false;

/** Thrown by initializeEngine on the BLS12-381 demo branch: the stock Railgun engine is BN254-only. */
export const STOCK_ENGINE_DISABLED_MESSAGE =
  'BLS12-381 demo branch (#674): the stock Railgun engine hashes and signs over BN254 and cannot talk to the ' +
  'BLS12-381 pool. Use @armada/sdk (createArmadaSdk) instead.';

export async function initializeEngine(
  walletSource: string = 'cctppoc',
  dbPath: string = DEFAULT_DB_PATH
): Promise<RailgunEngine> {
  // Fail loudly rather than produce BN254 notes, keys or proofs the BLS12-381 contracts would reject.
  if (!STOCK_ENGINE_ENABLED) throw new Error(STOCK_ENGINE_DISABLED_MESSAGE);
  if (engine) {
    console.log('Engine already initialized');
    return engine;
  }

  console.log('Initializing Railgun Engine...');
  console.log(`  Database: ${dbPath}`);
  console.log(`  Wallet source: ${walletSource}`);

  // Create LevelDB instance
  const db = leveldown(dbPath);

  // Initialize engine
  engine = await RailgunEngine.initForWallet(
    walletSource,
    db,
    artifactGetter,
    quickSyncEvents,
    quickSyncRailgunTransactionsV2,
    validateRailgunTxidMerkleroot,
    getLatestValidatedRailgunTxid,
    engineDebugger,
    false // skipMerkletreeScans
  );

  console.log('Engine initialized successfully');

  return engine;
}

/**
 * Shutdown the engine
 */
export async function shutdownEngine(): Promise<void> {
  if (engine) {
    await engine.unload();
    engine = undefined;
    console.log('Engine shut down');
  }
}

/**
 * Clear the database (for fresh start). Operates on the default path only; callers that
 * passed a custom `dbPath` to `initializeEngine` own their own teardown.
 */
export function clearDatabase(): void {
  if (fs.existsSync(DEFAULT_DB_PATH)) {
    fs.rmSync(DEFAULT_DB_PATH, { recursive: true, force: true });
    console.log('Database cleared');
  }
}
