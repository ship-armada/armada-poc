// ABOUTME: Tests the @armada/ui Progress card's bar: it runs from $0 to the funding target, with a tick and label at the minimum.
// ABOUTME: Covers the "% OF TARGET" stat and the minimum and target labels beside it.
// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Progress } from '@armada/ui'

// Relaunch figures: the contract's $250K minimum and the team's $750K target.
const MINIMUM = 250_000
const TARGET = 750_000

function renderBar(committedAmount: number, minimumAmount = MINIMUM, targetAmount = TARGET) {
  return render(
    <Progress
      committedAmount={committedAmount}
      minimumAmount={minimumAmount}
      targetAmount={targetAmount}
      daysLeft={null}
      animateOnMount={false}
    />,
  )
}

describe('Progress bar', () => {
  afterEach(cleanup)

  // WHY: the team reports progress toward its $750K target, in whole percent like the rest of the card.
  it('shows progress as a whole-number percent of the target', () => {
    renderBar(257_283)
    expect(screen.getByText('OF TARGET').parentElement?.textContent).toBe('34%OF TARGET')
  })

  // WHY: commitments can run past the target up to the sale maximum, so the percent is not capped.
  it('lets the percent pass 100% past the target', () => {
    renderBar(900_000)
    expect(screen.getByText('OF TARGET').parentElement?.textContent).toBe('120%OF TARGET')
  })

  // WHY: the bar's scale is the target, not the sale maximum: halfway to $750K fills half the bar.
  it('fills the bar in proportion to the target', () => {
    const { container } = renderBar(375_000)
    const widths = [...container.querySelectorAll<HTMLElement>('[style*="width"]')].map((el) =>
      parseFloat(el.style.width),
    )
    expect(widths.reduce((sum, w) => sum + w, 0)).toBeCloseTo(50)
  })

  it('fills the bar no further than the end past the target', () => {
    const { container } = renderBar(900_000)
    const widths = [...container.querySelectorAll<HTMLElement>('[style*="width"]')].map((el) =>
      parseFloat(el.style.width),
    )
    expect(widths.reduce((sum, w) => sum + w, 0)).toBeCloseTo(100)
  })

  it('labels the minimum and the target', () => {
    renderBar(100_000)
    expect(screen.getByText('MIN').parentElement?.textContent).toBe('$250KMIN')
    expect(screen.getByText('TARGET').parentElement?.textContent).toBe('$750KTARGET')
  })

  // WHY: the label names the tick, so it starts at the minimum's point on the bar.
  it('places the minimum label at the minimum on the bar', () => {
    renderBar(100_000)
    const label = screen.getByText('MIN').parentElement as HTMLElement
    expect(parseFloat(label.style.left)).toBeCloseTo(100 / 3)
  })

  // WHY: on profiles with no separate target (target = minimum) both labels would name the bar's end.
  it('labels only the target when the minimum is the target', () => {
    renderBar(100_000, 1_000_000, 1_000_000)
    expect(screen.getByText('TARGET').parentElement?.textContent).toBe('$1MTARGET')
    expect(screen.queryByText('MIN')).toBeNull()
  })

  it('shows no FUNDED or LEFT stats', () => {
    renderBar(100_000)
    expect(screen.queryByText(/FUNDED|LEFT/)).toBeNull()
  })
})
