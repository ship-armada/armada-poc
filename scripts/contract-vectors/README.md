# Contract Golden-Vector Capture Harness

Phase 1 of the contract implementation plan (`specs/PRIVACY_POOL_CONTRACT.md`).
Captures golden behavioral vectors for the deployed privacy pool system so the
Phase 2 rewrite can prove behavioral equivalence by replaying identical calldata
old-vs-new and comparing events / state / reverts / gas.

Output corpus: `test-foundry/fixtures/contract-vectors/` (one JSON per vector +
`manifest.json`).

## Boot (fresh local fixturenet — hub chain only)

**Time pinning matters for replay.** The corpus is time-dependent: the
gasless-wrapper vector carries an EIP-2612 permit whose deadline is capture
block.timestamp + 1h. Anvil boots with the wall clock and refuses to warp
backwards, so a fixturenet booted >1h after the corpus was generated will fail
`shield-gasless-wrapper` ("ERC20Permit: expired deadline") and cascade state
divergence into every later vector. Boot Anvil with its genesis clock pinned
to the corpus era (replay-check fails fast with this exact command if you
forget):

```bash
anvil --port 8545 --chain-id 31337 --block-time 1 --accounts 200 \
  --timestamp $(node -p "Math.floor(Date.parse(require('./test-foundry/fixtures/contract-vectors/manifest.json').generatedAt)/1000)")
```

(For capture itself, an unpinned clock is fine — `npm run chains` works.)

Terminal 2:

```bash
cd armada-poc
source config/local.env
npm run compile
npm run deploy:cctp:hub
npm run deploy:governance      # provides pool treasury + the timelock that owns the pool
npm run deploy:privacy-pool:hub # ends by handing pool ownership to the timelock
npm run deploy:gasless-wrapper:hub
```

Sepolia is never touched: all commands run against `localhost:8545`
(`DEPLOY_ENV=local`, `CCTP_MODE=mock`). The pool is single-chain, so no client
chains are deployed, and `deploy:cctp:hub` deploys only the mock USDC. The v1
corpus's cross-chain shield-in vectors (`shieldin-*`) were fabricated off-chain
and injected through the hub's `CCTPHookRouter`, which is archived with the rest
of the cross-chain design at git tag `pre-launch-scope-cut` (see `ARCHIVED.md`).

## Capture

```bash
source config/local.env
npx hardhat run scripts/contract-vectors/capture.ts --network hub
```

Writes 71 vectors + `manifest.json`. The capture is deterministic given a fresh
fixturenet (all pseudo-random field elements derive from
`keccak256("armada-vector:" + seed)`; a fresh Anvil + the fixed deploy sequence
yields identical contract addresses), so re-running reproduces identical
calldata, events and state transitions.

## Replay-check (Phase 2c differential-harness skeleton)

Single-deployment assertion mode — re-sends each vector's calldata and compares
recorded vs actual status / events / post-state reads:

It replays the v2 corpus by default (see below); set `REPLAY_FIXTURES_DIR` to replay another one.
Pin the fixturenet clock to the replayed corpus: boot Anvil as above, but read `generatedAt` from
`contract-vectors-v2/manifest.json` for the default corpus.

```bash
# Full replay against a FRESH fixturenet (boot as above, do NOT run capture).
# NOTE: Hardhat v2 rejects `--flag` passthrough (HH305) — use the env vars:
REPLAY_ALL=1 REPLAY_GENESIS=1 npx hardhat run scripts/contract-vectors/replay-check.ts --network hub

# Single vector (deployment must already be at that vector's pre-state):
REPLAY_IDS=v2-shield-flat-fee npx hardhat run scripts/contract-vectors/replay-check.ts --network hub

# The v1 corpus (historical; diverges by design, see below):
REPLAY_FIXTURES_DIR=test-foundry/fixtures/contract-vectors \
REPLAY_ALL=1 REPLAY_GENESIS=1 npx hardhat run scripts/contract-vectors/replay-check.ts --network hub
```

`--genesis` replicates the capture-time setup exactly (deploys the capture
mocks, mints USDC, sets approvals) and asserts the mocks land at the manifest's
recorded addresses. Phase 2c extends this into old-vs-new replay with
address-book substitution (see TODOs in `replay-check.ts`).

## Post-drift v2 corpus

`test-foundry/fixtures/contract-vectors-v2/` (captured by `capture-v2.ts`) covers the
behavioral surface main absorbed after the v1 corpus (deviation register D-15..D-18) that
the single-chain pool keeps: the flat shield fee, token blocklist admin,
deployer-gated initialize, and the reentrancy guard. It has 7 vectors. It was first captured from a fixturenet deployed from
the pre-rewrite contracts and replayed 24/24 against the rewritten contracts.

It was re-captured on 2026-10-14 from `main` @ `1f416cff` (the rewritten contracts, before
issue #606), because #606 requires a cross-chain unshield's `npk` to be the pool (D-21) and the
original cross-chain vectors used an EOA. Only those three vectors changed in substance
(`npk`, commitment hash, calldata); block numbers, tx hashes and gas shifted throughout. It
replays 24/24 against the contracts with #606 and the OQ-9 USDC check (gas +795 on the
cross-chain unshield path, +239 on local unshield).

It was re-captured again on 2026-10-26 for #365, which removed the vault's `setAdapter()` call
from `deploy_yield.ts`. That is one fewer deployer transaction, so everything deployed after the
yield step (the fee module and the genesis mocks) lands one nonce lower and the recorded
addresses no longer matched. No pool contract changed: with addresses mapped by label and
block numbers, hashes and gas ignored, the vectors are unchanged apart from the PrivacyPool
creation bytecode's metadata hash in `v2-initialize-nondeployer-revert`. Any deploy-script change
that adds or removes a deployer transaction before the fee module needs the same re-capture.

It was re-captured on 2026-10-28 for #155 (D-24), which makes `setShieldFee` revert while a fee
module is wired. The old `v2-admin-set-shield-fee-50` vector said "fee module detached", but the
capture never detached it, so it recorded a flat-fee change that did nothing. It is replaced by
`v2-admin-set-shield-fee-fee-module-active-revert`, which records the rejection. Its dependents now
point at `v2-admin-set-testing-mode-true`, and two shield descriptions now name the fee module
(50 bps base take) rather than a flat fee. No addresses moved. Apart from that vector, only these
metadata fields and the PrivacyPool creation bytecode in `v2-initialize-nondeployer-revert` changed.

It was re-captured again on 2026-10-28 for #633, which removed testing mode (and the
`tx.origin == 0xdead` verification bypass) from the pool. Six vectors went: the two testing-mode
admin vectors, and the four unshield vectors that relied on the bypass for their dummy proofs
(`v2-unshield-crosschain-bound`, `-unbound-revert`, `-no-hookrouter-revert`,
`v2-unshield-to-pool-revert`). Their behavior is covered elsewhere: the bound path by the #608 and
#616 invariant suites and the integration tests, the unbound and to-pool reverts by
`test/privacy_pool_adversarial.ts`, and the missing-hook-router revert by
`test-foundry/CrossChainUnshieldHookRouterRequired.t.sol` (added for this). No v2 vector needs a
proof any more. CI's single-vector replay now uses `v2-admin-set-remote-pool`.

It was re-captured on 2026-10-28 for #641 (D-28), which makes `setHookRouter` set-once and adds
the `HookRouterSet` / `ShieldFeeSet` events. `v2-admin-set-hook-router` now records `HookRouterSet`,
and the PrivacyPool creation bytecode in `v2-initialize-nondeployer-revert` changed. No addresses
moved; apart from block-derived fields (`lastEventBlock`, hashes, gas), nothing else changed.

It was re-captured on 2026-12-21 for #681, which made the pool single-chain. Seven cross-chain
vectors went: `v2-admin-set-remote-pool`, `v2-admin-set-remote-pool-102`,
`v2-admin-set-remote-hook-router`, `v2-admin-set-hook-router`, `v2-cctp-set-mock-relayer`,
`v2-shieldin-multi-note` and `v2-shieldin-no-notes-revert`. The surface they covered is archived
at git tag `pre-launch-scope-cut`. The remaining 11 vectors record the single-chain pool.

It was re-captured on 2026-12-21 for #683, which took the fee module out of the pool and the deploy
sequence. `v2-admin-set-shield-fee-fee-module-active-revert` went, along with the
`MockConfigurableFeeModule` genesis mock (the archived design is at git tag `pre-launch-scope-cut`,
see `ARCHIVED.md`). The deploy sets the flat shield fee to 50 bps, so the two shield vectors are
priced by it. With fewer deployer transactions the genesis mocks land at new addresses. The
remaining 10 vectors record the pool with its flat shield fee.

It was re-captured on 2026-12-21 for #682, which took yield out of the pool and the deploy
sequence (no Aave mock or yield deploy). The four adapter-registry vectors went
(`v2-admin-set-adapter-registry`, `v2-admin-set-adapter-registry-twice-revert`,
`v2-shield-privileged-adapter`, `v2-shield-unprivileged-with-registry`), along with the
`MockAdapterRegistry` genesis mock; the archived design is at git tag `pre-launch-scope-cut` (see
`ARCHIVED.md`). `v2-shield-flat-fee` replaces them: BOB shields 20 USDC, and the 0.1 USDC flat fee
goes to the treasury. With fewer deployer transactions the treasury, the pool and the genesis mocks
land at new addresses. The remaining 7 vectors record the pool with no fee-exempt caller.

It was re-captured on 2026-12-22 for #684, which took the pause, emergency-pause and withdraw-only
hooks out of the pool. The `MockShieldPauseController` genesis mock went (the archived design is at
git tag `pre-launch-scope-cut`, see `ARCHIVED.md`), so the blocklist vectors use a fixed stand-in
address, `BLOCKED_TOKEN` (`0x…B10C`): a blocked token's shield reverts in preimage validation
before any token call, so no contract is needed there. The deploy hands the pool to the governance
timelock, so the owner-only admin vectors (`v2-admin-add-to-blocklist`,
`v2-admin-block-usdc-revert`, `v2-admin-remove-from-blocklist`) are sent from the impersonated
`TIMELOCK` (`requiresImpersonation: "TIMELOCK"`). `MALICIOUS_TOKEN` lands at a new address, and
shield gas drops by the removed pause check. The corpus still has 7 vectors.

CI (`.github/workflows/ci.yml`, job `golden-vector-replay`) replays the full v2 corpus and, on a
separate fresh fixturenet, one vector selected by `REPLAY_IDS` (`v2-shield-flat-fee`),
on every PR. The v1 corpus is not
in CI: it intentionally diverges on the D-15/D-16/D-18 surface (see below).

Replay the v2 corpus (the default):

```bash
REPLAY_ALL=1 REPLAY_GENESIS=1 npx hardhat run scripts/contract-vectors/replay-check.ts --network hub
```

Replaying the v1 corpus against the rewritten contracts intentionally diverges on
exactly the changed surface (`admin-set-privileged-shield-caller` reverts — selector
removed; `shield-privileged-caller` — registry-derived privilege; `shield-gasless-wrapper`
— wrapper reworked upstream; `shieldin-*` — array payload; `unshield-atomic-crosschain`
— new signature) and everything downstream of them (state cascade). All other v1 vectors
still match; gas deltas on unchanged paths are now +0..+2,624 (the nonReentrant guard's
SSTORE) instead of the pre-port 0..−353.

## Proof policy (decision: testingMode bypass)

> **Historical (v1 corpus).** Testing mode was removed from the pool in #633, so current contracts
> cannot reproduce proofless transact vectors: `capture.ts` (v1) targets the pre-#633 contracts
> and no longer runs against current ones. The v2 corpus contains no proof-gated vectors.

The capture enables the pool's `testingMode` proof bypass early
(`admin-set-testing-mode-true`, itself a vector). Per spec §5.6 step 1 the
router's `verify()` then returns `true` without reading the proof, so:

- the **full 19-shape transact matrix** is captured with zero-valued dummy
  proofs — no circuit artifacts or proving time required;
- every transact/unshield vector is marked `proofsBypassed: true` in its JSON
  and in the manifest;
- shield / admin / shield-in / pause / edge vectors need no proofs at all.

Real-proof captures for circuit differential testing already exist separately
under `scripts/capture/` and are unaffected. `admin-set-testing-mode-false`
(final vector) restores production-like verification in the end state.

## Vector file format

Each `<id>.json` records:

| field | content |
|---|---|
| `tx.calldata` | full calldata hex (+ `decodedCall` with named args) |
| `setup` / `setupTxs` | human-readable prerequisites + executable setup txs (mock flag flips) |
| `requiresImpersonation` | address-book label when the sender has no key (v1: HOOK_ROUTER handler calls; v2: TIMELOCK for the owner-only admin vectors) |
| `preState` / `postState` | spec §12 invariant reads: `treeNumber`, `nextLeafIndex`, `merkleRoot`, `lastEventBlock`, `rootHistory[...]`, `nullifiers[...]`, USDC balances of pool/users/treasury/relayer/wrapper, admin config slots |
| `result.events` | ordered logs: address, topics, data, logIndex + decoded name/args |
| `result.returnData` / `result.revert` | return data hex, or exact revert reason string / Panic code + raw data |
| `result.gasUsed` | gas of the mined (possibly reverted) tx |

`manifest.json` indexes all vectors in a valid execution order with per-vector
`dependsOn`, the `addressBook` (label → address), boot commands and proof
policy. Replay across deployments must substitute addresses by label via
`decodedCall.args` (raw-calldata replay only works within one deployment, or
across deterministic fresh fixturenets).

## Capture-only helper contracts (NOT part of the system under test)

Compiled at capture time with the repo's bundled solc from inline sources
(`lib/mock-contracts.ts`) — no files added to `contracts/`:

- `MockShieldPauseController` (v1 corpus only; replay-check deploys it only when the address
  book has `MOCK_PAUSE`) — permissionless flags for
  `shieldsPaused/withdrawOnlyMode/emergencyPaused`. The real
  `ShieldPauseController` is security-council gated and the council is
  unset on a bare fixturenet.
- `MockConfigurableFeeModule` (v1 corpus only; replay-check deploys it only when the
  address book has `MOCK_FEE_MODULE`) — mode 0 zero-fee, mode 1 `totalFee = amount+1`
  (checked-subtraction panic path), mode 2 reverting `calculateShieldFee`
  (verbatim revert-bubbling path).
- `MockAdapterRegistry` (archived v2 captures only; replay-check deploys it only when the
  address book has `MOCK_ADAPTER_REGISTRY`) — settable `authorizedAdapters` /
  `withdrawOnlyAdapters` flags for the archived registry-derived shield-fee exemption.

The current v2 corpus's genesis deploys only `MaliciousReentrantToken` (a test contract under
`contracts/test/`, not an inline mock), before funding; the order is load-bearing for address
determinism.

## Uncovered

- **Merkle rollover (treeNumber > 0, I-3):** needs >65,536 leaf
  insertions. Cheapest possible route is ~66+ max-size batch `insertLeaves`
  transactions (~1B+ cumulative gas) of pure filler — judged not cheap for the
  golden corpus. The rollover code path itself is covered indirectly by
  Foundry invariant/fuzz tests (`test-foundry/MerkleFuzz.t.sol`,
  `PrivacyPoolInvariant.t.sol`), and the router/module event-position agreement at
  the boundary by `RolloverDesyncPoC.t.sol` (OQ-1, resolved). Recommendation for Phase 2: a dedicated
  bulk-fill differential script that asserts roots/event labeling at the
  rollover boundary, separate from the golden corpus.
- **Real SNARK verification:** bypassed by policy (see above). The VK-set
  revert path for unregistered shapes with testingMode OFF is also uncovered
  for the same reason; `scripts/verify_snark_mode.ts` + `scripts/capture/`
  e2e runs cover real verification today.

## Notes / observed behavior (all consistent with the spec)

- `setTestingMode` emitted `TestingModeSet` **twice** per call (OQ-8) — see
  `admin-set-testing-mode-true.json` (v1; the function was removed in #633).
- v1 only (the cross-chain surface is archived at git tag `pre-launch-scope-cut`): the
  archived hub deploy scripts did not call `setHookRouter` (set-once, #641) or configure the
  mock transmitter's relayer, so the capture records both as vectors
  (`admin-set-hook-router`, `cctp-set-mock-relayer`).
- v1 only: cross-chain shield-in pays shield fees out of the pool's own USDC balance
  (archived spec §7.2) — visible in `shieldin-*.json` (pool delta < minted amount).
- v1 only: `atomicCrossChainUnshield` returns `nonce = 0` (returnData captured) and the
  mock emits two `Approval`/`Transfer` pairs (approve + pull-and-burn).
- v1 only (the fee module is archived at git tag `pre-launch-scope-cut`): a malformed fee
  module (`totalFee > amount`) surfaces as `Panic(0x11)` bubbled verbatim; a reverting fee
  module bubbles its reason string verbatim (spec §5.7).
