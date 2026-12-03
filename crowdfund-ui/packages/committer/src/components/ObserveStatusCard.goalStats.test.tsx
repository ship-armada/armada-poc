// ABOUTME: Tests ObserveStatusCard's GOAL / MIN stats when the UI funding goal differs from the contract minimum.
// ABOUTME: Mocks a profile whose goal sits above its minimum, since no shipped profile currently has one.

import { render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import type { ContractState } from '@armada/crowdfund-shared'

vi.mock('@armada/crowdfund-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@armada/crowdfund-shared')>()
  return {
    ...actual,
    CROWDFUND_CONSTANTS: { ...actual.CONSTANTS_BY_PROFILE.relaunch, FUNDING_GOAL: 750_000n * 1_000_000n },
    HOP_CONFIGS: actual.HOP_CONFIGS_BY_PROFILE.relaunch,
    CROWDFUND_FEATURES: actual.FEATURES_BY_PROFILE.relaunch,
    TIER_NOUN: actual.TIER_NOUN_BY_PROFILE.relaunch,
    hopLabel: (hop: number) => actual.TIER_LABELS_BY_PROFILE.relaunch[hop] ?? `Hop-${hop}`,
  }
})

import { ObserveStatusCard } from './ObserveStatusCard'

const USDC = (n: number) => BigInt(n) * 1_000_000n

function makeState(hopCapped: [number, number, number]): ContractState {
  const hopStats = hopCapped.map((c) => ({
    totalCommitted: USDC(c),
    cappedCommitted: USDC(c),
    whitelistCount: 0,
    uniqueCommitters: 0,
  }))
  const capped = hopStats.reduce((sum, h) => sum + h.cappedCommitted, 0n)
  return {
    phase: 0, armLoaded: true, totalCommitted: capped, cappedDemand: capped, saleSize: 0n,
    windowStart: 0, windowEnd: 0, launchTeamInviteEnd: 0, finalizedAt: 0, claimDeadline: 0,
    refundMode: false, blockTimestamp: 0, hopStats, participantCount: 0, seedCount: 0,
    loading: false, error: null,
  }
}

describe('ObserveStatusCard with a funding goal above the minimum', () => {
  // WHY: the contract's minimum is the refund threshold; when the goal is set apart from it, the
  // Details card is the one place that minimum is shown, so it must stay visible beside the goal.
  it('shows both the goal and the minimum', () => {
    render(<ObserveStatusCard state={makeState([300_000, 0, 150_000])} />)
    expect(screen.getByText('FUNDED').parentElement?.textContent).toBe('60%FUNDED')
    expect(screen.getByText('GOAL').parentElement?.textContent).toBe('$750,000GOAL')
    expect(screen.getByText('MIN').parentElement?.textContent).toBe('$250,000MIN')
  })
})
