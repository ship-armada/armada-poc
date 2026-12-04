// ABOUTME: Crowdfund contract constants, hop configuration, and ABI fragments.
// ABOUTME: Single source of truth for the magic numbers referenced across the UI apps; selects between `mainnet` (default, the Launch 1 crowdfund), `medi` (Sepolia testnet) and `relaunch` profiles via `VITE_CROWDFUND_PROFILE` (Vite) or `CROWDFUND_PROFILE` (Node).

/** Deployment profile — selects which set of contract constants the UI uses. */
export type CrowdfundProfile = 'mainnet' | 'medi' | 'relaunch'

/** Every known profile name, in a fixed order. */
export const CROWDFUND_PROFILES: readonly CrowdfundProfile[] = ['mainnet', 'medi', 'relaunch']

/** Whether a string names a known profile (used by env validation to refuse typos). */
export function isCrowdfundProfile(value: string): value is CrowdfundProfile {
  return (CROWDFUND_PROFILES as readonly string[]).includes(value)
}

/** Sale size + lifecycle parameters that vary between deployments. Mirrors
 *  what the contracts were deployed with — must stay in lockstep with the
 *  on-chain values for the active profile. */
export interface CrowdfundConstants {
  /** Sale size parameters (USDC, 6 decimals) */
  readonly BASE_SALE: bigint
  readonly MAX_SALE: bigint
  readonly MIN_SALE: bigint
  readonly ELASTIC_TRIGGER: bigint
  /** UI-only funding target (USDC, 6 decimals): the scale of the progress bars, which show progress
   *  as a percent of it, with a tick at MIN_SALE (the contract's refund threshold). Not a contract
   *  parameter. Profiles without a separate target set it to MIN_SALE. */
  readonly FUNDING_GOAL: bigint
  /** USDC per ARM (6-decimal USDC = 1e6). */
  readonly ARM_PRICE: bigint
  readonly MAX_SEEDS: number
  readonly LAUNCH_TEAM_HOP1_BUDGET: number
  readonly LAUNCH_TEAM_HOP2_BUDGET: number
  readonly MIN_COMMIT: bigint
  /** Window / phase durations (seconds). */
  readonly WINDOW_DURATION: number
  readonly LAUNCH_TEAM_INVITE_PERIOD: number
  readonly CLAIM_DEADLINE_DURATION: number
  /** Matches ArmadaGovernor.QUIET_PERIOD_DURATION. */
  readonly GOVERNANCE_QUIET_PERIOD: number
  /** How finalize() splits the sale between hops (see lib/allocation.ts): `waterfall` is the
   *  floor/ceiling waterfall (Launch 1, medi); `hop2Reserve` gives hop 2 first priority for
   *  HOP2_RESERVE_USDC, with unused capacity rolling both ways (relaunch). */
  readonly ALLOCATION_MODEL: AllocationModel
  /** Waterfall model only: hop-2 floors as a share of the sale. */
  readonly HOP2_BASE_FLOOR_BPS: number
  readonly HOP2_EXTRA_FLOOR_BPS: number
  /** hop2Reserve model only: hop 2's first-priority capacity (USDC, 6 decimals). */
  readonly HOP2_RESERVE_USDC: bigint
  /** USDC paid to the launch team on a successful finalize, before the treasury (0 = none). */
  readonly TEAM_PAYMENT_USDC: bigint
}

/** The allocation algorithm a deployment's contract runs at finalize(). */
export type AllocationModel = 'waterfall' | 'hop2Reserve'

/** UI features that differ between deployments. */
export interface CrowdfundFeatures {
  /** Invite a known address on-chain (`invite`), alongside invite links. */
  readonly directInvites: boolean
  /** The self-fill ("max out") flow: self-invites plus per-hop commits in one multicall. */
  readonly selfFill: boolean
  /** Hide hop-1 team inviter wallets from participant-facing views and show their invitees as
   *  invited by the Armada root (see lib/publicEvents.ts). */
  readonly hideTeamWallets: boolean
}

/** Per-hop configuration matching the contract's hopConfigs[3] */
export interface HopConfig {
  readonly ceilingBps: number
  readonly capUsdc: bigint
  readonly maxInvites: number
  readonly maxInvitesReceived: number
}

export const CONSTANTS_BY_PROFILE: Record<CrowdfundProfile, CrowdfundConstants> = {
  mainnet: {
    BASE_SALE: 1_200_000n * 10n ** 6n,
    MAX_SALE: 1_800_000n * 10n ** 6n,
    MIN_SALE: 1_000_000n * 10n ** 6n,
    FUNDING_GOAL: 1_000_000n * 10n ** 6n, // the minimum: no separate target
    ELASTIC_TRIGGER: 1_500_000n * 10n ** 6n,
    ARM_PRICE: 1_000_000n,
    MAX_SEEDS: 180,
    LAUNCH_TEAM_HOP1_BUDGET: 100,
    LAUNCH_TEAM_HOP2_BUDGET: 120,
    MIN_COMMIT: 50n * 10n ** 6n,
    WINDOW_DURATION: 21 * 24 * 60 * 60, // 21 days
    LAUNCH_TEAM_INVITE_PERIOD: 21 * 24 * 60 * 60, // 21 days (equal to WINDOW_DURATION)
    CLAIM_DEADLINE_DURATION: 1095 * 24 * 60 * 60, // 3 years
    GOVERNANCE_QUIET_PERIOD: 10 * 24 * 60 * 60, // 10 days
    ALLOCATION_MODEL: 'waterfall',
    HOP2_BASE_FLOOR_BPS: 500, // 5%
    HOP2_EXTRA_FLOOR_BPS: 1000, // additional 10%, funded from hop-0's ceiling
    HOP2_RESERVE_USDC: 0n,
    TEAM_PAYMENT_USDC: 0n,
  },
  medi: {
    BASE_SALE: 1_000n * 10n ** 6n,
    MAX_SALE: 1_500n * 10n ** 6n,
    MIN_SALE: 800n * 10n ** 6n,
    FUNDING_GOAL: 800n * 10n ** 6n, // the minimum: no separate target
    ELASTIC_TRIGGER: 1_250n * 10n ** 6n,
    ARM_PRICE: 1_000_000n,
    MAX_SEEDS: 25,
    LAUNCH_TEAM_HOP1_BUDGET: 15,
    LAUNCH_TEAM_HOP2_BUDGET: 15,
    // $10, matching the `MIN_COMMIT = 10 * 1e6` the deployed medi-Sepolia contracts
    // were compiled with. MIN_COMMIT is a contract constant, not a deploy parameter,
    // so this must match the bytecode of the instance the profile targets. A lower UI
    // value would let users submit a commit the contract reverts with "below minimum
    // commitment".
    MIN_COMMIT: 10n * 10n ** 6n,
    WINDOW_DURATION: 14 * 24 * 60 * 60, // 14 days
    LAUNCH_TEAM_INVITE_PERIOD: 14 * 24 * 60 * 60, // 14 days (equal to WINDOW_DURATION on medi-Sepolia)
    CLAIM_DEADLINE_DURATION: 60 * 24 * 60 * 60, // 60 days
    GOVERNANCE_QUIET_PERIOD: 1 * 24 * 60 * 60, // 1 day
    ALLOCATION_MODEL: 'waterfall',
    HOP2_BASE_FLOOR_BPS: 500, // 5%
    HOP2_EXTRA_FLOOR_BPS: 0, // medi-Sepolia contracts predate the extra hop-2 floor
    HOP2_RESERVE_USDC: 0n,
    TEAM_PAYMENT_USDC: 0n,
  },
  relaunch: {
    BASE_SALE: 1_800_000n * 10n ** 6n,
    MAX_SALE: 1_800_000n * 10n ** 6n, // equal to BASE_SALE: no elastic expansion
    MIN_SALE: 250_000n * 10n ** 6n,
    FUNDING_GOAL: 750_000n * 10n ** 6n, // the team's target; the $250K minimum is the tick on the bar
    ELASTIC_TRIGGER: 1_800_000n * 10n ** 6n,
    ARM_PRICE: 1_000_000n,
    MAX_SEEDS: 500,
    LAUNCH_TEAM_HOP1_BUDGET: 1, // the team inviter wallet
    LAUNCH_TEAM_HOP2_BUDGET: 500,
    MIN_COMMIT: 100n * 10n ** 6n,
    WINDOW_DURATION: 5 * 24 * 60 * 60, // 5 days (extendable on-chain up to MAX_WINDOW_DURATION)
    LAUNCH_TEAM_INVITE_PERIOD: 5 * 24 * 60 * 60, // 5 days (equal to WINDOW_DURATION)
    CLAIM_DEADLINE_DURATION: 1095 * 24 * 60 * 60, // 3 years
    GOVERNANCE_QUIET_PERIOD: 10 * 24 * 60 * 60, // 10 days
    ALLOCATION_MODEL: 'hop2Reserve',
    HOP2_BASE_FLOOR_BPS: 0, // waterfall model only
    HOP2_EXTRA_FLOOR_BPS: 0,
    HOP2_RESERVE_USDC: 300_000n * 10n ** 6n,
    TEAM_PAYMENT_USDC: 250_000n * 10n ** 6n,
  },
}

export const HOP_CONFIGS_BY_PROFILE: Record<
  CrowdfundProfile,
  readonly [HopConfig, HopConfig, HopConfig]
> = {
  mainnet: [
    { ceilingBps: 6000, capUsdc: 15_000n * 10n ** 6n, maxInvites: 3, maxInvitesReceived: 1 },
    { ceilingBps: 4500, capUsdc: 4_000n * 10n ** 6n, maxInvites: 2, maxInvitesReceived: 10 },
    { ceilingBps: 0, capUsdc: 1_000n * 10n ** 6n, maxInvites: 0, maxInvitesReceived: 20 },
  ],
  medi: [
    { ceilingBps: 7000, capUsdc: 50n * 10n ** 6n, maxInvites: 3, maxInvitesReceived: 1 },
    { ceilingBps: 4500, capUsdc: 20n * 10n ** 6n, maxInvites: 2, maxInvitesReceived: 10 },
    { ceilingBps: 0, capUsdc: 10n * 10n ** 6n, maxInvites: 0, maxInvitesReceived: 20 },
  ],
  // Backers (the brief's known contributors) / the team inviter wallet ($0 cap, invite links only) /
  // Community (the brief's invited contributors; $10k per invite, stacking to 20). ceilingBps is
  // unused by the reserve model (0, as on-chain).
  relaunch: [
    { ceilingBps: 0, capUsdc: 100_000n * 10n ** 6n, maxInvites: 0, maxInvitesReceived: 1 },
    { ceilingBps: 0, capUsdc: 0n, maxInvites: 100, maxInvitesReceived: 1 },
    { ceilingBps: 0, capUsdc: 10_000n * 10n ** 6n, maxInvites: 0, maxInvitesReceived: 20 },
  ],
}

/** Display names for hops 0/1/2. The relaunch names its tiers (Backer / Team / Community; the specs keep
 *  the team brief's "known" and "invited contributors" for hops 0 and 2); other profiles number them. */
export const TIER_LABELS_BY_PROFILE: Record<CrowdfundProfile, readonly [string, string, string]> = {
  mainnet: ['Hop-0', 'Hop-1', 'Hop-2'],
  medi: ['Hop-0', 'Hop-1', 'Hop-2'],
  relaunch: ['Backer', 'Team', 'Community'],
}

/** What a hop is called in participant-facing copy (headers, filters): the relaunch names tiers. */
export const TIER_NOUN_BY_PROFILE: Record<CrowdfundProfile, 'Hop' | 'Tier'> = {
  mainnet: 'Hop',
  medi: 'Hop',
  relaunch: 'Tier',
}

export const FEATURES_BY_PROFILE: Record<CrowdfundProfile, CrowdfundFeatures> = {
  mainnet: { directInvites: true, selfFill: true, hideTeamWallets: false },
  medi: { directInvites: true, selfFill: true, hideTeamWallets: false },
  // Outside contributors join only through team-wallet invite links, shown as launch-team invites.
  relaunch: { directInvites: false, selfFill: false, hideTeamWallets: true },
}

/** Map a raw profile name to a profile. Unset and unknown values fall back to
 *  `mainnet`, so existing mainnet-targeted builds need no env change; the apps'
 *  startup env validation rejects unknown values on production builds. */
export function parseCrowdfundProfile(raw: string | undefined): CrowdfundProfile {
  const value = raw?.trim() ?? ''
  return isCrowdfundProfile(value) ? value : 'mainnet'
}

/** Resolve the active profile. In the Vite apps, `import.meta.env.VITE_*` is
 *  replaced at build time (vitest exposes the same surface). Node consumers such
 *  as the indexer have no `import.meta.env`, so they read `CROWDFUND_PROFILE` from
 *  `process.env` instead. We cast `import.meta` and `globalThis` because this
 *  package's tsconfig references neither `vite/client` nor Node types (kept free of
 *  both so either kind of consumer can import the module). */
function resolveCrowdfundProfile(): CrowdfundProfile {
  const env = (import.meta as ImportMeta & { env?: { VITE_CROWDFUND_PROFILE?: string } }).env
  const nodeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  return parseCrowdfundProfile(env?.VITE_CROWDFUND_PROFILE ?? nodeEnv?.CROWDFUND_PROFILE)
}

export const CROWDFUND_PROFILE: CrowdfundProfile = resolveCrowdfundProfile()

export const CROWDFUND_CONSTANTS: CrowdfundConstants =
  CONSTANTS_BY_PROFILE[CROWDFUND_PROFILE]

export const HOP_CONFIGS: readonly [HopConfig, HopConfig, HopConfig] =
  HOP_CONFIGS_BY_PROFILE[CROWDFUND_PROFILE]

export const CROWDFUND_FEATURES: CrowdfundFeatures = FEATURES_BY_PROFILE[CROWDFUND_PROFILE]

export const TIER_LABELS: readonly [string, string, string] = TIER_LABELS_BY_PROFILE[CROWDFUND_PROFILE]

export const TIER_NOUN: 'Hop' | 'Tier' = TIER_NOUN_BY_PROFILE[CROWDFUND_PROFILE]

/** ABI fragments for event parsing and contract reads.
 *  Must match the indexed flags + param shape of the on-chain events exactly
 *  — ethers' `Interface.parseLog` looks up the fragment by topic[0] (selector,
 *  insensitive to indexed flags) but then decodes topics vs data using the
 *  fragment's indexed/non-indexed layout. A mismatch makes parseLog throw,
 *  which our event parser silently swallows, so the corresponding events go
 *  missing from the graph entirely. Cross-check against the events block in
 *  `contracts/crowdfund/ArmadaCrowdfund.sol` whenever this list changes. */
export const CROWDFUND_ABI_FRAGMENTS = [
  'event ArmLoaded(address indexed caller, uint256 balance, uint256 required)',
  'event SeedAdded(address indexed seed)',
  'event Invited(address indexed inviter, address indexed invitee, uint8 indexed hop, uint256 nonce)',
  'event LaunchTeamInvited(address indexed invitee, uint8 hop)',
  'event Committed(address indexed participant, uint8 indexed hop, uint256 amount)',
  'event Finalized(uint256 saleSize, uint256 allocatedArm, uint256 netProceeds, bool refundMode, uint256 cappedDemand, uint256 totalCommitted)',
  'event Cancelled(address indexed caller, uint256 timestamp)',
  'event Allocated(address indexed participant, uint256 armTransferred, uint256 refundUsdc, address delegate)',
  'event AllocatedHop(address indexed participant, uint8 indexed hop, uint256 acceptedUsdc)',
  'event RefundClaimed(address indexed participant, uint256 usdcAmount)',
  'event InviteNonceRevoked(address indexed inviter, uint256 nonce)',
  'event UnallocatedArmWithdrawn(address indexed treasury, uint256 amount)',
  'event WindowExtended(uint256 previousEnd, uint256 newEnd)',
  'event LaunchTeamPaid(address indexed recipient, uint256 amount)',
  'function phase() view returns (uint8)',
  'function armLoaded() view returns (bool)',
  'function totalCommitted() view returns (uint256)',
  'function cappedDemand() view returns (uint256)',
  'function getEstimatedCappedDemand() view returns (uint256 globalCapped, uint256[3] perHopCapped)',
  'function saleSize() view returns (uint256)',
  'function windowStart() view returns (uint256)',
  'function windowEnd() view returns (uint256)',
  'function launchTeamInviteEnd() view returns (uint256)',
  'function MAX_WINDOW_DURATION() view returns (uint256)',
  'function finalizedAt() view returns (uint256)',
  'function claimDeadline() view returns (uint256)',
  'function refundMode() view returns (bool)',
  'function totalAllocatedArm() view returns (uint256)',
  'function totalArmTransferred() view returns (uint256)',
  'function launchTeam() view returns (address)',
  'function securityCouncil() view returns (address)',
  'function treasury() view returns (address)',
  'function getHopStats(uint8 hop) view returns (uint256 totalCommitted, uint256 cappedCommitted, uint32 uniqueCommitters, uint32 whitelistCount)',
  'function getLaunchTeamBudgetRemaining() view returns (uint256 hop1Remaining, uint256 hop2Remaining)',
  'function getParticipantCount() view returns (uint256)',
  'function computeAllocation(address addr) view returns (uint256 armAmount, uint256 refundUsdc)',
  'function computeAllocationAtHop(address addr, uint8 hop) view returns (uint256 armAmount, uint256 refundUsdc)',
  'function claimed(address) view returns (bool)',
  'function getEffectiveCap(address addr, uint8 hop) view returns (uint256)',
  'function getInvitesRemaining(address addr, uint8 hop) view returns (uint16)',
  'function getInvitesReceived(address addr, uint8 hop) view returns (uint16)',
  'function getCommitment(address addr, uint8 hop) view returns (uint256 committed)',
  'function usedNonces(address inviter, uint256 nonce) view returns (bool)',
  // Write functions (used by committer and admin)
  'function commit(uint8 hop, uint256 amount) external',
  'function invite(address invitee, uint8 inviterHop) external',
  // Batches multiple of the above calls into one tx (OZ Multicall, delegatecall
  // to self — msg.sender preserved). Used by the self-fill ("max out") flow to
  // bundle self-invites + per-hop commits atomically.
  'function multicall(bytes[] data) returns (bytes[] results)',
  'function commitWithInvite(address inviter, uint8 fromHop, uint256 nonce, uint256 deadline, bytes signature, uint256 amount) external',
  'function revokeInviteNonce(uint256 nonce) external',
  'function claim(address delegate) external',
  'function claimRefund() external',
  'function addSeeds(address[] seeds) external',
  'function addSeed(address seed) external',
  'function loadArm() external',
  'function finalize() external',
  'function cancel() external',
  'function withdrawUnallocatedArm() external',
  'function launchTeamInvite(address invitee, uint8 fromHop) external',
  'function extendWindow(uint256 newEnd) external',
] as const

/** ERC-20 ABI fragments for USDC approval and balance checks */
export const ERC20_ABI_FRAGMENTS = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
] as const
