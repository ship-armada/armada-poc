// ABOUTME: Formatting utilities for USDC amounts, ARM tokens, addresses, and countdowns. Pure functions, no React or ethers dependency.
// ABOUTME: parseUsdcInput / formatUsdc / formatUsdcPlain / truncateAddress are kept in LOCKSTEP with apps/armada-interface/src/lib/format.ts — any change must land in both files in the same PR. Tracked for eth-utils extraction in .claude/ARMADA_INTERFACE_POLISH.md.

import { TIER_LABELS, TIER_NOUN } from './constants.js'

/** Format a USDC amount (6 decimals) as a dollar string, e.g. "$1,200,000" */
export function formatUsdc(amount: bigint): string {
  const dollars = Number(amount) / 1e6
  return `$${dollars.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}

/** Short dollar form for headline amounts: "$1.5M", "$250K"; below $1,000 the full formatUsdc form. */
export function formatUsdcShort(amount: bigint): string {
  const dollars = Number(amount) / 1e6
  const trim = (n: number) => n.toFixed(2).replace(/\.?0+$/, '')
  if (dollars >= 1_000_000) return `$${trim(dollars / 1_000_000)}M`
  if (dollars >= 1_000) return `$${trim(dollars / 1_000)}K`
  return formatUsdc(amount)
}

/** USDC (6 decimals) as a dollar number, cents kept — for display math; round at the label. */
export function usdcToDollars(amount: bigint): number {
  return Number(amount) / 1e6
}

/** Format USDC as a plain number string without dollar sign, for input fields */
export function formatUsdcPlain(amount: bigint): string {
  return (Number(amount) / 1e6).toString()
}

/**
 * Categorised parse error returned from {@link parseUsdcInput}. Surfaced via the result's
 * `error` field; `value` is always present (0n on error) so the common UI gating pattern
 * `value > 0n` still works.
 *
 *  'invalid'           — not a plain decimal ("abc", "NaN", "Infinity", scientific notation like
 *                        "1e3", a leading "+", grouping commas, multiple dots, or a lone ".")
 *  'negative'          — number is negative
 *  'too-many-decimals' — input has more than 6 fractional digits; truncation would lose precision
 */
export type UsdcInputError = 'invalid' | 'negative' | 'too-many-decimals'

export interface UsdcInputResult {
  /** Parsed raw 6-decimal bigint. Always 0n when `error` is set. */
  value: bigint
  /** Categorised parse error; undefined when the input is a valid USDC amount. */
  error?: UsdcInputError
}

/**
 * Parse a USDC input string into a 6-decimal raw bigint with categorised errors.
 *
 * Unlike the previous string-truncating impl, this version distinguishes "the user hasn't typed
 * yet" (empty/0 → `{ value: 0n }`) from "the user typed something invalid" (e.g. >6dp →
 * `{ value: 0n, error: 'too-many-decimals' }`). UI surfaces the error via a dedicated inline
 * message instead of silently rounding.
 */
export function parseUsdcInput(input: string): UsdcInputResult {
  const trimmed = input.trim()
  if (trimmed === '') return { value: 0n }

  // Categorize a leading '-' as 'negative' before the shape check so "-5" / "-0.01" report
  // 'negative' rather than 'invalid'.
  if (trimmed.startsWith('-')) return { value: 0n, error: 'negative' }

  // Pure decimal-string parsing — NO parseFloat/Number. parseFloat loses precision at 6dp:
  // parseFloat("8.165") * 1e6 is 8164999.99…, which Math.floor'd to 8164999 (off by one). We
  // validate the shape (optional integer part, optional single dot, optional fraction) then
  // assemble the raw bigint from the digit groups directly, so the result is exact. The shape
  // check also rejects scientific notation ("1e3"), a leading "+", grouping commas, multiple
  // dots, and a lone ".".
  if (trimmed === '.' || !/^\d*\.?\d*$/.test(trimmed)) {
    return { value: 0n, error: 'invalid' }
  }

  const dot = trimmed.indexOf('.')
  const whole = dot === -1 ? trimmed : trimmed.slice(0, dot)
  const frac = dot === -1 ? '' : trimmed.slice(dot + 1)

  // >6 fractional digits would lose precision — surface 'too-many-decimals' rather than truncate.
  if (frac.length > 6) return { value: 0n, error: 'too-many-decimals' }

  const wholePart = whole === '' ? 0n : BigInt(whole)
  const fracPart = frac === '' ? 0n : BigInt(frac.padEnd(6, '0'))
  return { value: wholePart * 1_000_000n + fracPart }
}

/** Format an ARM amount (18 decimals) as a token string, e.g. "1,200,000 ARM" */
export function formatArm(amount: bigint): string {
  const tokens = Number(amount) / 1e18
  return `${tokens.toLocaleString('en-US', { maximumFractionDigits: 2 })} ARM`
}

/** Truncate an Ethereum address to "0x1234...abcd" format */
export function truncateAddress(address: string): string {
  if (address.length <= 10) return address
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}

/** Format a duration in seconds as a human-readable countdown, e.g. "6d 14h" */
export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return 'expired'

  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)

  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

/** Threshold under which the Progress / stats "time left" becomes a live HH:MM:SS counter. */
export const TIME_LEFT_COUNTER_THRESHOLD_S = 48 * 60 * 60

/** Live HH:MM:SS counter (hours may exceed 24). */
export function formatTimeLeftCounter(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Crowdfund "time left" countdown shared by the stats banner, the hero progress
 * tag, and the invite splash so they always agree.
 *
 * - ≥ 48h → whole days ("2 days", "1 day")
 * - &lt; 48h → HH:MM:SS counter (live-ticked by consumers)
 * - ≤ 0 → ''
 */
export function formatTimeLeft(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < TIME_LEFT_COUNTER_THRESHOLD_S) return formatTimeLeftCounter(seconds)
  const days = Math.floor(seconds / 86400)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** Remaining whole seconds until an absolute deadline (unix ms or Date), floored at 0. */
export function endsAtToRemainingSeconds(endsAt: number | Date, nowMs = Date.now()): number {
  const endMs = typeof endsAt === 'number' ? endsAt : endsAt.getTime()
  return Math.max(0, Math.floor((endMs - nowMs) / 1000))
}

/** "May 28, 2:42 PM EDT" from a unix timestamp (seconds), in the viewer's own
 *  timezone unless `timeZone` (an IANA name such as "Europe/Berlin") is given.
 *  The zone is always printed so a local time can't be mistaken for UTC; en-US
 *  names only US zones and UTC/GMT, so elsewhere it is an offset ("GMT+1",
 *  "GMT+5:30"). No year, so tooltips stay on one line. Returns '' at or before 0. */
export function formatLocalDateTime(unixSeconds: number, timeZone?: string): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return ''
  return new Date(unixSeconds * 1000).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {}),
  })
}

/** "2026-12-01 16:00 UTC" from a unix timestamp (seconds). Unambiguous across
 *  timezones, for operator-facing views such as the event logs. Returns '' at or
 *  before 0. */
export function formatUtcDateTime(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return ''
  return `${new Date(unixSeconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/**
 * Hover-tooltip detail for a crowdfund countdown: the local end timestamp, e.g.
 * "Ends Jun 14, 2:42 PM EDT" (no year, fits on one line). Shared by the stats banner
 * and the hero progress tag so both tooltips read identically. `seconds` is the
 * remaining duration — used only to suppress the tooltip once the deadline has
 * passed; `windowEndUnix` is the absolute deadline (unix seconds). Returns '' at
 * or past the deadline, or when the deadline is unknown.
 */
export function formatTimeLeftDetail(seconds: number, windowEndUnix: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const end = formatLocalDateTime(windowEndUnix)
  return end ? `Ends ${end}` : ''
}

/**
 * Hover-tooltip detail for the pre-open countdown: the local opening timestamp,
 * e.g. "Opens Oct 14, 6:00 PM EDT" (no year, fits on one line). `windowStartUnix`
 * is the absolute opening time (unix seconds). Returns '' when unknown.
 */
export function formatOpensAtDetail(windowStartUnix: number): string {
  const start = formatLocalDateTime(windowStartUnix)
  return start ? `Opens ${start}` : ''
}

/**
 * Pre-open countdown for the hero's opening card: zero-padded
 * "02d 04h 12m 33s" so the counter keeps a steady width as it ticks.
 * Returns '' at or past the opening.
 */
export function formatOpensCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${pad(d)}d ${pad(h)}h ${pad(m)}m ${pad(s)}s`
}

/** Get human-readable phase name */
export function phaseName(phase: number): string {
  switch (phase) {
    case 0: return 'Active'
    case 1: return 'Finalized'
    case 2: return 'Canceled'
    default: return 'Unknown'
  }
}

/** Get Tailwind color classes for a phase badge */
export function phaseColor(phase: number): string {
  switch (phase) {
    case 0: return 'bg-info/20 text-info'
    case 1: return 'bg-success/20 text-success'
    case 2: return 'bg-destructive/20 text-destructive'
    default: return 'bg-muted text-muted-foreground'
  }
}

/** Get hop label for display: the active profile's tier name (e.g. "Hop-1", or "Team" on the relaunch). */
export function hopLabel(hop: number): string {
  return TIER_LABELS[hop] ?? `Hop-${hop}`
}

/** Upper-case tag form of hopLabel, for chips and pills (e.g. "HOP-1", or "TEAM" on the relaunch). */
export function hopTagLabel(hop: number): string {
  return hopLabel(hop).toUpperCase()
}

/** The profile's word for a hop in running copy: "hop" / "hops", or "tier" / "tiers" on the relaunch. */
export function tierWord(plural = false): string {
  const word = TIER_NOUN.toLowerCase()
  return plural ? `${word}s` : word
}

/** Tag for a wallet that holds positions at more than one hop: "MULTI-HOP", or "MULTI-TIER". */
export function multiTierTagLabel(): string {
  return `MULTI-${TIER_NOUN.toUpperCase()}`
}
