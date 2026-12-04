// ABOUTME: Tests the @armada/ui Progress card's countdown detail line (e.g. "Ends Dec 8, 11:00 AM EST").
// ABOUTME: The line is always in the DOM next to the countdown; its CSS shows it only on touch screens (no hover).
// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Progress } from '@armada/ui'

const DETAIL = 'Ends Dec 8, 11:00 AM EST'

describe('Progress countdown detail line', () => {
  afterEach(cleanup)

  // WHY: touch screens can't hover, so the countdown's tooltip is effectively hidden
  // there. The same text has to be readable without hovering.
  it('renders the detail text without hovering the countdown', () => {
    render(<Progress daysLeft="3 DAYS LEFT" daysLeftTooltip={DETAIL} animateOnMount={false} />)
    expect(screen.getByText(DETAIL)).toBeTruthy()
  })

  it('renders no detail line when there is no detail', () => {
    const { container } = render(<Progress daysLeft="3 DAYS LEFT" animateOnMount={false} />)
    expect(container.querySelector('[data-testid="progress-time-detail"]')).toBeNull()
  })

  it('renders no detail line when the countdown is suppressed', () => {
    render(<Progress daysLeft={null} daysLeftTooltip={DETAIL} animateOnMount={false} />)
    expect(screen.queryByText(DETAIL)).toBeNull()
  })
})
