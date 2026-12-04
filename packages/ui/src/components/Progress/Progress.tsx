// ABOUTME: Crowdfund progress card — committed amount, gradient fill bar, threshold line, and status tags.
// ABOUTME: Ported from the armada-crowdfund mockup; under 48h remaining the time-left tag is a live HH:MM:SS counter.

import {
  cloneElement,
  isValidElement,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { BarTrackTicks } from '../BarTrackTicks'
import { Tag, type TagDot } from '../Tag'
import { Tooltip } from '../Tooltip'
import styles from './Progress.module.css'

const TIME_LEFT_COUNTER_THRESHOLD_S = 48 * 60 * 60

function formatTimeLeftCounter(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatTimeLeftTag(seconds: number, countdown: ProgressCountdown): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  // 'opens' (pre-open) mode is a deviation from the mockup, which has no
  // pre-open state: the tag counts down to the window opening instead.
  if (seconds < TIME_LEFT_COUNTER_THRESHOLD_S) {
    const counter = formatTimeLeftCounter(seconds)
    return countdown === 'opens' ? `OPENS IN ${counter}` : counter
  }
  const days = Math.floor(seconds / 86400)
  const dayLabel = `${days} ${days === 1 ? 'DAY' : 'DAYS'}`
  return countdown === 'opens' ? `OPENS IN ${dayLabel}` : `${dayLabel} LEFT`
}

function endsAtToRemainingSeconds(endsAt: number | Date, nowMs = Date.now()): number {
  const endMs = typeof endsAt === 'number' ? endsAt : endsAt.getTime()
  return Math.max(0, Math.floor((endMs - nowMs) / 1000))
}

/** What `endsAt` counts down to: the window closing ('ends', the default) or,
 *  before the sale starts, the window opening ('opens'). */
export type ProgressCountdown = 'ends' | 'opens'

export interface ProgressProps {
  title?: string
  totalCommitted?: string
  committedAmount?: number // raw number e.g. 857000
  /** The funding target: the full bar scale, and what "% OF TARGET" measures toward. */
  targetAmount?: number // e.g. 750000
  /** The sale's minimum: the tick on the bar, labelled MIN when below the target. */
  minimumAmount?: number // e.g. 250000
  /** Countdown tag text (e.g. "3 DAYS LEFT"). Pass `null` to suppress.
   *  Ignored when `endsAt` is set. */
  daysLeft?: string | null
  /** Optional exact-time detail shown in a hover tooltip on the countdown tag. */
  daysLeftTooltip?: string
  /**
   * Absolute end of the commit window (unix ms or Date). Under 48h remaining
   * the tag becomes a live HH:MM:SS counter; at ≥ 48h it shows "N DAYS LEFT".
   */
  endsAt?: number | Date | null
  /** Countdown wording for `endsAt` — "N DAYS LEFT" ('ends') or
   *  "OPENS IN N DAYS" ('opens'). Defaults to 'ends'. */
  countdown?: ProgressCountdown
  participants?: string
  className?: string
  animateOnMount?: boolean
  hideStatus?: boolean
  status?: string
  statusDot?: TagDot
  /** Optional action aligned with the title (e.g. Claim when finalized). */
  headerAction?: ReactNode
}

// Deviation from the mockup, which abbreviated to $Nk / $N.NM: the crowdfund
// shows the exact committed amount, rounded to the nearest dollar.
function formatCommitted(amount: number) {
  if (!Number.isFinite(amount)) return '$0'
  return `$${Math.round(amount).toLocaleString('en-US')}`
}

/** Short dollar form for headline amounts: "$1.8M", "$250K", "$0". Mirrors formatUsdcShort in
 *  @armada/crowdfund-shared, which this package cannot import. */
function formatShortDollars(amount: number) {
  const trim = (n: number) => n.toFixed(2).replace(/\.?0+$/, '')
  if (amount >= 1_000_000) return `$${trim(amount / 1_000_000)}M`
  if (amount >= 1_000) return `$${trim(amount / 1_000)}K`
  return formatCommitted(amount)
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3)
}

function useEndsAtLabel(
  endsAt: number | Date | null | undefined,
  countdown: ProgressCountdown,
): string | null | undefined {
  const endMs =
    endsAt == null ? null : typeof endsAt === 'number' ? endsAt : endsAt.getTime()

  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (endMs == null) return
    if (endsAtToRemainingSeconds(endMs, Date.now()) <= 0) return
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [endMs])

  if (endMs == null) return undefined
  return formatTimeLeftTag(endsAtToRemainingSeconds(endMs, nowMs), countdown)
}

export function Progress({
  title = 'Armada Crowdfund',
  totalCommitted,
  committedAmount = 857000,
  targetAmount = 1800000,
  minimumAmount = 1200000,
  daysLeft = '3 DAYS LEFT',
  daysLeftTooltip,
  endsAt = null,
  countdown = 'ends',
  participants = '85 PARTICIPANTS',
  className,
  animateOnMount = true,
  hideStatus = false,
  status = 'ACTIVE',
  statusDot = 'active',
  headerAction,
}: ProgressProps) {
  const endsAtLabel = useEndsAtLabel(endsAt, countdown)
  const timeLeftLabel = endsAt != null ? (endsAtLabel ?? null) : daysLeft

  const endMsForMode =
    endsAt == null ? null : typeof endsAt === 'number' ? endsAt : endsAt.getTime()
  const remainingForMode =
    endMsForMode == null ? 0 : endsAtToRemainingSeconds(endMsForMode)
  const isLiveCounter =
    endMsForMode != null &&
    remainingForMode > 0 &&
    remainingForMode < TIME_LEFT_COUNTER_THRESHOLD_S

  // Deviation from the mockup port, whose bar ran to the sale maximum with FUNDED / LEFT stats
  // toward a minimum: the bar runs from $0 to the target, with the tick at the minimum, and the
  // stat is the percent of the target. The percent is not capped at 100%: commitments can run past
  // the target (up to the sale maximum) while the fill stops at the bar's end.
  const filledPct = Math.max(0, Math.min(100, (committedAmount / targetAmount) * 100))
  const minimumPct = Math.min(100, (minimumAmount / targetAmount) * 100)
  const percentOfTarget = Math.max(0, Math.round((committedAmount / targetAmount) * 100))
  // Where the minimum is the target (profiles with no separate target) the tick and its label
  // would sit on the bar's end beside the target label, so both are left out.
  const showMinimum = minimumAmount < targetAmount

  const finalCommittedLabel = useMemo(() => {
    return totalCommitted ?? formatCommitted(committedAmount)
  }, [totalCommitted, committedAmount])

  const [animatedPct, setAnimatedPct] = useState(() => (animateOnMount ? 0 : filledPct))
  const [animatedAmount, setAnimatedAmount] = useState(() =>
    animateOnMount ? 0 : committedAmount,
  )

  useEffect(() => {
    if (!animateOnMount) {
      setAnimatedPct(filledPct)
      setAnimatedAmount(committedAmount)
      return
    }

    let raf = 0
    const start = performance.now()
    const durationMs = 1100

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      const e = easeOutCubic(t)
      setAnimatedPct(filledPct * e)
      setAnimatedAmount(committedAmount * e)
      if (t < 1) raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [animateOnMount, filledPct, committedAmount])

  const gradientFillPct = Math.min(animatedPct, minimumPct)
  const overMinimumFillPct = Math.max(0, animatedPct - minimumPct)

  return (
    <div
      className={[styles.card, hideStatus && styles.cardSansStatus, className]
        .filter(Boolean)
        .join(' ')}
    >
      {!hideStatus && (
        <div className={styles.status}>
          <div className={styles.titleRow}>
            <p className={styles.title}>{title}</p>
            {headerAction ? <div className={styles.headerAction}>{headerAction}</div> : null}
          </div>
          <div className={styles.tags}>
            <Tag label={status} dot={statusDot} />
            {timeLeftLabel != null &&
              (daysLeftTooltip ? (
                <Tooltip variant="centered" content={daysLeftTooltip} placement="bottom">
                  <Tag
                    label={timeLeftLabel}
                    className={isLiveCounter ? styles.timeCounter : undefined}
                  />
                </Tooltip>
              ) : (
                <Tag
                  label={timeLeftLabel}
                  className={isLiveCounter ? styles.timeCounter : undefined}
                />
              ))}
            <Tag label={participants} />
          </div>
          {/* Deviation from the mockup port: the tooltip text repeated as a line under
              the tags, shown only on touch screens (CSS `hover: none`), which can't
              hover to open the tooltip. Hidden wherever hover works, so the card's
              desktop layout is unchanged. */}
          {timeLeftLabel != null && daysLeftTooltip ? (
            <p className={styles.timeDetail} data-testid="progress-time-detail">
              {daysLeftTooltip}
            </p>
          ) : null}
        </div>
      )}

      <div
        className={[
          styles.progressSection,
          hideStatus && styles.progressSectionDashboard,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className={styles.amountBlock}>
          <span className={styles.amountLabel}>Total Committed</span>
          <p className={styles.amount}>
            {animateOnMount ? formatCommitted(animatedAmount) : finalCommittedLabel}
          </p>
        </div>

        <div className={styles.barWrapper}>
          <div className={styles.barTrack}>
            <BarTrackTicks />
            <div className={styles.barFillGradient} style={{ width: `${gradientFillPct}%` }} />
            {overMinimumFillPct > 0 && (
              <div
                className={styles.barFillOverMin}
                style={{ left: `${minimumPct}%`, width: `${overMinimumFillPct}%` }}
              />
            )}
            {showMinimum && <div className={styles.threshold} style={{ left: `${minimumPct}%` }} />}
          </div>

          <div className={styles.barLabels}>
            <div className={styles.labelLeft}>
              <div className={styles.stat}>
                <span className={styles.statValue}>{percentOfTarget}%</span>
                <span className={styles.statKey}>OF TARGET</span>
              </div>
            </div>
            {/* The minimum's label starts at its tick, as the mockup's MIN FUND label did; the
                target's label sits at the bar's end. Deviation from the mockup port, which
                labelled only the minimum. */}
            {showMinimum && (
              <div
                className={[styles.stat, styles.labelMinimum].join(' ')}
                style={{ left: `${minimumPct}%` }}
              >
                <span className={styles.statValue}>{formatShortDollars(minimumAmount)}</span>
                <span className={styles.statKey}>MIN</span>
              </div>
            )}
            <div className={[styles.stat, styles.labelTarget].join(' ')}>
              <span className={styles.statValue}>{formatShortDollars(targetAmount)}</span>
              <span className={styles.statKey}>TARGET</span>
            </div>
          </div>
        </div>

        {headerAction && isValidElement(headerAction) ? (
          <div className={styles.footerAction}>
            {cloneElement(headerAction as ReactElement)}
          </div>
        ) : null}
      </div>
    </div>
  )
}
