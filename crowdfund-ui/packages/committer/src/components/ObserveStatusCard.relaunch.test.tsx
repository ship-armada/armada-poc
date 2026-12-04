// ABOUTME: Tests for ObserveStatusCard under the relaunch profile: no Team row, reserve/remainder labels,
// ABOUTME: no expansion badge, and fill measured against each tier's capacity. Mocks the shared profile values.

import { render, screen, within } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { formatUsdc, type ContractState } from '@armada/crowdfund-shared'

vi.mock('@armada/crowdfund-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@armada/crowdfund-shared')>()
  return {
    ...actual,
    CROWDFUND_CONSTANTS: actual.CONSTANTS_BY_PROFILE.relaunch,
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

/** Cells of the per-hop table row whose first cell names `tier`. */
function rowCells(tier: string): string[] {
  const row = screen.getAllByRole('row').find((r) => within(r).queryAllByRole('cell')[0]?.textContent === tier)
  if (!row) throw new Error(`no row for ${tier}`)
  return within(row).getAllByRole('cell').map((c) => c.textContent ?? '')
}

describe('ObserveStatusCard on the relaunch profile', () => {
  // WHY: team inviter wallets are hidden from public views, so their (always $0) hop-1 row must not
  // appear; the public sale has two tiers.
  it('shows only the Backer and Community tiers', () => {
    render(<ObserveStatusCard state={makeState([300_000, 0, 50_000])} />)
    expect(screen.getByRole('columnheader', { name: 'Tier' })).toBeTruthy()
    const tiers = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    expect(tiers).toEqual(['Backer', 'Community'])
  })

  // WHY: the relaunch has no bps ceilings, hop-2 floor or expansion: the Community tier has a $300K
  // reserve and Backer takes the remainder. Fill is demand against the most a tier could absorb (its
  // allocation plus the $1.45M still unallocated), so an undersubscribed tier reads well below 100%.
  it('labels the reserve and remainder, measures fill against capacity, and drops the sale-size badge', () => {
    render(<ObserveStatusCard state={makeState([300_000, 0, 50_000])} />)
    const invited = rowCells('Community')
    expect(invited[1]).toBe('$300K reserve')
    expect(invited[invited.length - 1]).toBe('3%') // $50k of $50k + $1.45M
    const known = rowCells('Backer')
    expect(known[1]).toBe('Remainder')
    expect(known[known.length - 1]).toBe('17%') // $300k of $300k + $1.45M
    expect(screen.queryByText(/BASE|EXPANDED/)).toBeNull()
  })

  // WHY: the reserve means Backer demand that fills the sale cannot crowd the Community tier out: its
  // $10K is allocated in full (fill 100%), and Backer is pro-rated into the rest.
  it('keeps the Community tier inside its reserve when Backer demand fills the sale', () => {
    render(<ObserveStatusCard state={makeState([1_800_000, 0, 10_000])} />)
    const invited = rowCells('Community')
    expect(invited[7]).toBe(formatUsdc(USDC(10_000))) // Est. alloc
    expect(invited[invited.length - 1]).toBe('100%')
    const known = rowCells('Backer')
    expect(known[7]).toBe(formatUsdc(USDC(1_790_000)))
    expect(known[known.length - 1]).toBe('101%') // $1.8M of $1.79M: pro-rated
  })

  // WHY: the relaunch reports progress toward the team's $750K target on a bar that runs to it, laid
  // out like the hero Progress card: the percent on the left, the contract's $250K minimum (the
  // refund threshold) labelled at its tick, and the target at the bar's end.
  it('measures progress toward the $750K target and labels the minimum and the target', () => {
    render(<ObserveStatusCard state={makeState([100_000, 0, 50_000])} />)
    const percent = screen.getByText('OF TARGET').parentElement as HTMLElement
    const minimum = screen.getByText('MIN').parentElement as HTMLElement
    const target = screen.getByText('TARGET').parentElement as HTMLElement
    expect(percent.textContent).toBe('20%OF TARGET')
    expect(minimum.textContent).toBe('$250KMIN')
    expect(target.textContent).toBe('$750KTARGET')
    expect(screen.queryByText(/FUNDED|LEFT|GOAL/)).toBeNull()
    // Left to right: percent, minimum, target.
    const order = [...(percent.closest('[class*="barLabels"]')?.querySelectorAll('[class*="stat"]') ?? [])]
      .map((el) => el.textContent)
      .filter((t) => t === percent.textContent || t === minimum.textContent || t === target.textContent)
    expect(order).toEqual(['20%OF TARGET', '$250KMIN', '$750KTARGET'])
  })

  // WHY: the minimum's label names the tick, so it starts at the minimum's point on the bar.
  it('places the minimum label at the minimum on the bar', () => {
    render(<ObserveStatusCard state={makeState([100_000, 0, 50_000])} />)
    const minimum = screen.getByText('MIN').parentElement as HTMLElement
    expect(parseFloat(minimum.style.left)).toBeCloseTo(100 / 3)
  })

  // WHY: the bar runs to the target, matching the hero Progress card: $150K of $750K fills a fifth.
  it('fills the bar in proportion to the target', () => {
    const { container } = render(<ObserveStatusCard state={makeState([100_000, 0, 50_000])} />)
    const bar = container.querySelector('[class*="barTrack"]')
    const widths = [...(bar?.querySelectorAll<HTMLElement>('[style*="width"]') ?? [])].map((el) =>
      parseFloat(el.style.width),
    )
    expect(widths.reduce((sum, w) => sum + w, 0)).toBeCloseTo(20)
  })

  // WHY: with no elastic expansion the sale size is always the $1.8M maximum, already shown as
  // "of $1,800,000 max"; a "Projected size" line repeated it and suggested the size could change.
  it('shows no projected or sale size line', () => {
    render(<ObserveStatusCard state={makeState([300_000, 0, 50_000])} />)
    expect(screen.queryByText(/Projected size|Sale size/)).toBeNull()
  })
})
