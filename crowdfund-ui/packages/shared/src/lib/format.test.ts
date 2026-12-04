// ABOUTME: Unit tests for formatting utilities.
// ABOUTME: Covers USDC/ARM formatting, address truncation, countdown, phase/hop labels.

import { describe, it, expect } from 'vitest'
import {
  formatUsdc,
  formatUsdcPlain,
  usdcToDollars,
  parseUsdcInput,
  formatArm,
  truncateAddress,
  formatCountdown,
  formatTimeLeft,
  formatTimeLeftDetail,
  formatOpensAtDetail,
  formatOpensCountdown,
  formatUtcDateTime,
  formatLocalDateTime,
  hopLabel,
  hopTagLabel,
  multiTierTagLabel,
  tierWord,
  formatUsdcShort,
  phaseName,
  phaseColor,
} from './format.js'

describe('usdcToDollars', () => {
  it('keeps the cents (no truncation to whole dollars)', () => {
    expect(usdcToDollars(11_416_800_000n)).toBe(11_416.8)
  })

  it('converts zero', () => {
    expect(usdcToDollars(0n)).toBe(0)
  })
})

describe('formatUsdc', () => {
  it('formats zero', () => {
    expect(formatUsdc(0n)).toBe('$0')
  })

  it('formats whole dollar amounts', () => {
    expect(formatUsdc(1_200_000n * 10n ** 6n)).toBe('$1,200,000')
  })

  it('formats amounts with cents', () => {
    expect(formatUsdc(15_000_500_000n)).toBe('$15,000.5')
  })

  it('formats small amounts', () => {
    expect(formatUsdc(10n * 10n ** 6n)).toBe('$10')
  })
})

describe('formatUsdcPlain', () => {
  it('formats without dollar sign', () => {
    expect(formatUsdcPlain(15_000n * 10n ** 6n)).toBe('15000')
  })

  it('formats zero', () => {
    expect(formatUsdcPlain(0n)).toBe('0')
  })

  it('formats fractional amounts', () => {
    expect(formatUsdcPlain(1_500_000n)).toBe('1.5')
  })
})

describe('parseUsdcInput', () => {
  // New result-type API kept in lockstep with apps/armada-interface/src/lib/format.ts.
  // See that file's tests for the full rationale; cases here mirror the same matrix so any
  // future divergence is caught immediately.

  it('parses whole numbers', () => {
    expect(parseUsdcInput('15000')).toEqual({ value: 15_000n * 10n ** 6n })
  })

  it('parses decimal amounts', () => {
    expect(parseUsdcInput('15000.50')).toEqual({ value: 15_000_500_000n })
  })

  it('returns no error for empty / whitespace (user hasn\'t typed yet)', () => {
    expect(parseUsdcInput('')).toEqual({ value: 0n })
    expect(parseUsdcInput('   ')).toEqual({ value: 0n })
  })

  it('reports invalid for non-numeric input', () => {
    expect(parseUsdcInput('abc')).toEqual({ value: 0n, error: 'invalid' })
  })

  it('reports negative for negative numbers', () => {
    expect(parseUsdcInput('-100')).toEqual({ value: 0n, error: 'negative' })
  })

  it('reports too-many-decimals before silent truncation would lose precision', () => {
    expect(parseUsdcInput('1.1234567')).toEqual({ value: 0n, error: 'too-many-decimals' })
  })

  it('accepts exactly 6 decimal places (boundary)', () => {
    expect(parseUsdcInput('1.123456')).toEqual({ value: 1_123_456n })
  })

  it('scales without float error (string-based, not Math.floor)', () => {
    // 8469.8 * 1e6 === 8469799999.999… — Math.floor would drop a µUSDC.
    expect(parseUsdcInput('8469.8')).toEqual({ value: 8_469_800_000n })
    expect(parseUsdcInput('1026.82')).toEqual({ value: 1_026_820_000n })
  })

  it('handles a leading decimal and trailing dot', () => {
    expect(parseUsdcInput('.5')).toEqual({ value: 500_000n })
    expect(parseUsdcInput('5.')).toEqual({ value: 5_000_000n })
  })

  it('parses zero', () => {
    expect(parseUsdcInput('0')).toEqual({ value: 0n })
  })

  it('parses with exact decimal precision — no float rounding (P1-21)', () => {
    // WHY: the parseFloat impl returned 8164999n for "8.165" (8.165 * 1e6 is 8164999.99… in
    // IEEE-754, Math.floor dropped the cent). Pure decimal-string assembly is exact. Locked
    // regression cases — kept in lockstep with apps/armada-interface/src/lib/format.test.ts.
    expect(parseUsdcInput('8.165')).toEqual({ value: 8_165_000n })
    expect(parseUsdcInput('1.000001')).toEqual({ value: 1_000_001n })
    expect(parseUsdcInput('1e3')).toEqual({ value: 0n, error: 'invalid' })
  })

  it('rejects malformed decimal shapes as invalid', () => {
    expect(parseUsdcInput('1,000')).toEqual({ value: 0n, error: 'invalid' })
    expect(parseUsdcInput('1.2.3')).toEqual({ value: 0n, error: 'invalid' })
    expect(parseUsdcInput('.')).toEqual({ value: 0n, error: 'invalid' })
    expect(parseUsdcInput('+5')).toEqual({ value: 0n, error: 'invalid' })
  })

  it('accepts bare leading/trailing dot forms exactly', () => {
    expect(parseUsdcInput('.5')).toEqual({ value: 500_000n })
    expect(parseUsdcInput('5.')).toEqual({ value: 5_000_000n })
  })
})

describe('formatArm', () => {
  it('formats ARM amounts', () => {
    expect(formatArm(1_200_000n * 10n ** 18n)).toBe('1,200,000 ARM')
  })

  it('formats zero', () => {
    expect(formatArm(0n)).toBe('0 ARM')
  })
})

describe('truncateAddress', () => {
  it('truncates standard address', () => {
    expect(truncateAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')).toBe('0xf39F...2266')
  })

  it('returns short strings unchanged', () => {
    expect(truncateAddress('0x1234')).toBe('0x1234')
  })
})

describe('formatCountdown', () => {
  it('shows expired for zero or negative', () => {
    expect(formatCountdown(0)).toBe('expired')
    expect(formatCountdown(-100)).toBe('expired')
  })

  it('shows days and hours', () => {
    expect(formatCountdown(6 * 86400 + 14 * 3600)).toBe('6d 14h')
  })

  it('shows hours and minutes', () => {
    expect(formatCountdown(2 * 3600 + 30 * 60)).toBe('2h 30m')
  })

  it('shows minutes only', () => {
    expect(formatCountdown(45 * 60)).toBe('45m')
  })

  it('shows 0m for very short durations', () => {
    expect(formatCountdown(30)).toBe('0m')
  })
})

describe('formatTimeLeft', () => {
  it('returns empty string at or past the deadline', () => {
    expect(formatTimeLeft(0)).toBe('')
    expect(formatTimeLeft(-100)).toBe('')
    expect(formatTimeLeft(Number.NaN)).toBe('')
  })

  it('shows whole days while at least 48 hours remain (floors)', () => {
    // 2d16h floors to "2 days" — no rounding up to 3.
    expect(formatTimeLeft(2 * 86400 + 16 * 3600)).toBe('2 days')
    expect(formatTimeLeft(2 * 86400)).toBe('2 days')
  })

  it('switches to an HH:MM:SS counter under 48 hours', () => {
    // Exactly 1 day is under the 48h threshold → counter, not "1 day".
    expect(formatTimeLeft(86400)).toBe('24:00:00')
    expect(formatTimeLeft(86400 + 23 * 3600)).toBe('47:00:00')
    expect(formatTimeLeft(13 * 3600 + 24 * 60 + 5)).toBe('13:24:05')
    expect(formatTimeLeft(3600)).toBe('01:00:00')
    expect(formatTimeLeft(9 * 60)).toBe('00:09:00')
    expect(formatTimeLeft(30)).toBe('00:00:30')
  })

  it('uses the counter at just under 48 hours and days at exactly 48 hours', () => {
    expect(formatTimeLeft(48 * 3600 - 1)).toBe('47:59:59')
    expect(formatTimeLeft(48 * 3600)).toBe('2 days')
  })
})

// Trailing timezone as en-US prints it after AM/PM: a name ("EST", "UTC") or a GMT
// offset ("GMT+5:30"). Anchored on AM/PM so the meridiem itself can't satisfy it.
const LOCAL_ZONE_SUFFIX = /[AP]M (?:[A-Z]{2,5}|GMT[+-]\d{1,2}(?::\d{2})?)$/

describe('formatLocalDateTime', () => {
  const DEC_8_1600_UTC = Date.UTC(2026, 11, 8, 16, 0) / 1000

  it('names the timezone for US zones', () => {
    expect(formatLocalDateTime(DEC_8_1600_UTC, 'America/New_York')).toBe('Dec 8, 11:00 AM EST')
  })

  it('falls back to a GMT offset for zones en-US has no name for', () => {
    expect(formatLocalDateTime(DEC_8_1600_UTC, 'Europe/Berlin')).toBe('Dec 8, 5:00 PM GMT+1')
    expect(formatLocalDateTime(DEC_8_1600_UTC, 'Asia/Kolkata')).toBe('Dec 8, 9:30 PM GMT+5:30')
  })

  it('uses the viewer\'s own timezone by default', () => {
    expect(formatLocalDateTime(DEC_8_1600_UTC)).toMatch(LOCAL_ZONE_SUFFIX)
  })

  it('returns empty when the timestamp is unknown', () => {
    expect(formatLocalDateTime(0)).toBe('')
  })
})

describe('formatTimeLeftDetail', () => {
  it('returns empty string at or past the deadline', () => {
    expect(formatTimeLeftDetail(0, 1_700_000_000)).toBe('')
    expect(formatTimeLeftDetail(-1, 1_700_000_000)).toBe('')
  })

  it('shows only the local end timestamp, prefixed with "Ends" and no year', () => {
    const detail = formatTimeLeftDetail(2 * 86400, 1_700_000_000)
    // The timestamp text is timezone-dependent, so assert the shape: an "Ends "
    // prefix, a 4-digit year nowhere in the string, and a single line.
    expect(detail.startsWith('Ends ')).toBe(true)
    expect(detail).not.toMatch(/\b\d{4}\b/)
    expect(detail).not.toContain('\n')
  })

  // WHY: users can't tell a local time from a UTC one unless the zone is spelled out.
  it('ends with the viewer\'s timezone', () => {
    expect(formatTimeLeftDetail(2 * 86400, 1_700_000_000)).toMatch(LOCAL_ZONE_SUFFIX)
  })

  it('returns empty when the deadline is unknown', () => {
    expect(formatTimeLeftDetail(22 * 60, 0)).toBe('')
  })
})

describe('formatOpensAtDetail', () => {
  it('shows the local opening timestamp, prefixed with "Opens" and no year', () => {
    const detail = formatOpensAtDetail(1_700_000_000)
    expect(detail.startsWith('Opens ')).toBe(true)
    expect(detail).not.toMatch(/\b\d{4}\b/)
    expect(detail).not.toContain('\n')
  })

  it('ends with the viewer\'s timezone', () => {
    expect(formatOpensAtDetail(1_700_000_000)).toMatch(LOCAL_ZONE_SUFFIX)
  })

  it('returns empty when the opening time is unknown', () => {
    expect(formatOpensAtDetail(0)).toBe('')
  })
})

describe('formatUtcDateTime', () => {
  // WHY: operator views (event logs) show deadlines that signers compare against Safe
  // summaries written in UTC; a local-time rendering would differ by the viewer's offset.
  it('renders minutes-precision UTC regardless of the local timezone', () => {
    expect(formatUtcDateTime(Date.UTC(2026, 11, 1, 16, 0, 59) / 1000)).toBe('2026-12-01 16:00 UTC')
  })

  it('returns empty when the timestamp is unknown', () => {
    expect(formatUtcDateTime(0)).toBe('')
  })
})

describe('formatOpensCountdown', () => {
  it('shows zero-padded days, hours, minutes and seconds', () => {
    expect(formatOpensCountdown(2 * 86400 + 4 * 3600 + 12 * 60 + 33)).toBe('02d 04h 12m 33s')
  })

  it('keeps every unit under a minute so the counter width stays steady', () => {
    expect(formatOpensCountdown(59)).toBe('00d 00h 00m 59s')
  })

  it('returns empty at or past the opening', () => {
    expect(formatOpensCountdown(0)).toBe('')
    expect(formatOpensCountdown(-5)).toBe('')
  })
})

describe('hopLabel', () => {
  it('labels hop 0 as Hop-0', () => {
    expect(hopLabel(0)).toBe('Hop-0')
  })

  it('labels hop 1', () => {
    expect(hopLabel(1)).toBe('Hop-1')
  })

  it('labels hop 2', () => {
    expect(hopLabel(2)).toBe('Hop-2')
  })

  it('handles unknown hops', () => {
    expect(hopLabel(3)).toBe('Hop-3')
  })
})

describe('phaseName', () => {
  it('returns Active for phase 0', () => {
    expect(phaseName(0)).toBe('Active')
  })

  it('returns Finalized for phase 1', () => {
    expect(phaseName(1)).toBe('Finalized')
  })

  it('returns Canceled for phase 2', () => {
    expect(phaseName(2)).toBe('Canceled')
  })

  it('returns Unknown for invalid phase', () => {
    expect(phaseName(99)).toBe('Unknown')
  })
})

describe('phaseColor', () => {
  it('returns info color for Active', () => {
    expect(phaseColor(0)).toContain('info')
  })

  it('returns success color for Finalized', () => {
    expect(phaseColor(1)).toContain('success')
  })

  it('returns destructive color for Canceled', () => {
    expect(phaseColor(2)).toContain('destructive')
  })

  it('returns muted for unknown phase', () => {
    expect(phaseColor(99)).toContain('muted')
  })
})

describe('hopTagLabel', () => {
  // WHY: chips and pills show the tier in upper case; on the mainnet profile that must stay the
  // familiar "HOP-n" (relaunch tier names come from TIER_LABELS_BY_PROFILE, tested in constants).
  it('upper-cases the active profile hop label', () => {
    expect(hopTagLabel(0)).toBe('HOP-0')
    expect(hopTagLabel(1)).toBe('HOP-1')
    expect(hopTagLabel(2)).toBe('HOP-2')
  })
})

describe('formatUsdcShort', () => {
  // WHY: sale-size copy reads "$1.5M sale" rather than "$1,500,000 sale"; amounts below a thousand
  // fall back to the full form.
  it('abbreviates millions and thousands, trimming trailing zeros', () => {
    expect(formatUsdcShort(1_500_000_000_000n)).toBe('$1.5M')
    expect(formatUsdcShort(1_000_000_000_000n)).toBe('$1M')
    expect(formatUsdcShort(250_000_000_000n)).toBe('$250K')
    expect(formatUsdcShort(50_000_000n)).toBe('$50')
  })
})

describe('tierWord / multiTierTagLabel', () => {
  // WHY: on hop-numbered profiles (Launch 1, medi) the shared copy keeps its hop wording.
  it('says hop and MULTI-HOP outside the relaunch', () => {
    expect(tierWord()).toBe('hop')
    expect(tierWord(true)).toBe('hops')
    expect(multiTierTagLabel()).toBe('MULTI-HOP')
  })
})

