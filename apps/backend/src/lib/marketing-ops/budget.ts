import { MedusaError } from "@medusajs/framework/utils"
import {
  detectBudgetDrift,
  type DriftFinding,
} from "../marketing-channels/states"
import type {
  CampaignSnapshot,
  SpendDay,
  SpendReport,
} from "../marketing-channels/types"
import { sumMinor } from "../ops/money"
import { mulMinor } from "../pricing/int"

/**
 * Governed campaign budgets with delayed spend (brief deliverable 2).
 *
 * Every governed spend decision (activation, budget change, resume) opens a
 * budget version: a date range, a daily budget and a governance reservation
 * of `daily × days` under the version's own governance key. Ad providers
 * report spend late, so a version is confirmed in two steps
 * (contract 6.1 `confirm`):
 * 1. When the provider accepts the call: `succeeded` without amount, so the
 *    reservation is `committed` (money may leave from now on).
 * 2. When the provider reports every day of the version's range as final:
 *    `succeeded` with the actual amount, so the reservation is `confirmed`.
 *    An amount above the reservation is recorded as it is; governance then
 *    marks the overrun and emits `ac.governance.budget_overrun`.
 * A budget change or a pause closes the open version at the day of the
 * change; the next governed call opens a new version from then on.
 *
 * Days are UTC calendar days, the mock providers' reporting day (GUESS for
 * live providers; PROMPT-008 reports use Europe/Amsterdam).
 */

export const MAX_CAMPAIGN_DAYS = 90
const DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

export type VersionState = "committed" | "confirmed" | "released" | "uncertain"

export type BudgetVersion = {
  n: number
  governance_key: string
  from: string
  to: string
  daily_minor: number
  currency: string
  reserved_minor: number
  state: VersionState
  confirmed_minor: number | null
}

const bad = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

export function assertDay(day: string, label = "day"): string {
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw bad(`invalid_${label}`)
  }
  return day
}

export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10)
}

export function addDays(day: string, n: number): string {
  return dayOf(new Date(Date.parse(`${assertDay(day)}T00:00:00Z`) + n * DAY_MS))
}

/** Inclusive number of days; 0 when `to` is before `from`. */
export function daysInRange(from: string, to: string): number {
  const a = Date.parse(`${assertDay(from, "from")}T00:00:00Z`)
  const b = Date.parse(`${assertDay(to, "to")}T00:00:00Z`)
  return b < a ? 0 : (b - a) / DAY_MS + 1
}

export function assertCampaignRange(from: string, to: string): void {
  const days = daysInRange(from, to)
  if (days < 1) throw bad("invalid_range: end before start")
  if (days > MAX_CAMPAIGN_DAYS) throw bad("invalid_range: too long")
}

/** Reservation of a version: `daily × days` (exact integer, throws on overflow). */
export function reservationFor(
  daily_minor: number,
  from: string,
  to: string
): number {
  if (!Number.isSafeInteger(daily_minor) || daily_minor < 0) {
    throw bad("invalid_daily_minor")
  }
  return mulMinor(daily_minor, daysInRange(from, to))
}

export function openVersion(
  versions: readonly BudgetVersion[],
  input: {
    governance_key: string
    from: string
    to: string
    daily_minor: number
    currency: string
  }
): BudgetVersion {
  return {
    n: versions.length + 1,
    governance_key: input.governance_key,
    from: input.from,
    to: input.to,
    daily_minor: input.daily_minor,
    currency: input.currency,
    reserved_minor: reservationFor(input.daily_minor, input.from, input.to),
    state: "committed",
    confirmed_minor: null,
  }
}

/** The version that is still open for new spend (the newest committed one ending on or after `day`). */
export function currentVersion(
  versions: readonly BudgetVersion[],
  day: string
): BudgetVersion | null {
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i]
    if (v.state === "committed" && v.to >= day && v.from <= day) return v
  }
  return null
}

/** Ends the range of every still-open version at `last_day` (a pause or a budget change). */
export function closeOpenVersions(
  versions: readonly BudgetVersion[],
  last_day: string
): BudgetVersion[] {
  return versions.map((v) =>
    v.state === "committed" && v.to > last_day ? { ...v, to: last_day } : v
  )
}

export type SettleDecision =
  | { action: "confirm"; amount_minor: number }
  | { action: "wait"; reason: "range_open" | "spend_pending" }
  | { action: "none" }

/**
 * Whether a committed version can be confirmed with its actual spend.
 * `report` is the provider's spend for exactly the version's range (null for
 * an empty range: confirmed at 0).
 */
export function settleVersion(
  v: BudgetVersion,
  report: Pick<SpendReport, "days" | "complete" | "currency"> | null,
  today: string
): SettleDecision {
  if (v.state !== "committed") return { action: "none" }
  if (daysInRange(v.from, v.to) === 0) {
    return { action: "confirm", amount_minor: 0 }
  }
  if (v.to >= today) return { action: "wait", reason: "range_open" }
  if (!report || !report.complete || report.currency !== v.currency) {
    return { action: "wait", reason: "spend_pending" }
  }
  const days = report.days.filter((d) => d.day >= v.from && d.day <= v.to)
  return {
    action: "confirm",
    amount_minor: sumMinor(days.map((d) => d.amount_minor)),
  }
}

/**
 * Budget and spend drift per version with `detectBudgetDrift`: the provider's
 * budget must equal the open version's budget, and no day may spend more than
 * the version covering that day allows. A day no version covers (spend while
 * we consider the campaign closed) is drift too.
 */
export function budgetFindings(
  versions: readonly BudgetVersion[],
  snapshot: Pick<CampaignSnapshot, "budget"> | null,
  days: readonly SpendDay[],
  today: string
): DriftFinding[] {
  const out: DriftFinding[] = []
  const open = currentVersion(versions, today)
  if (open && snapshot) {
    out.push(
      ...detectBudgetDrift(
        { daily_minor: open.daily_minor, currency: open.currency },
        snapshot
      )
    )
  }
  for (const v of versions) {
    const own = days.filter((d) => d.day >= v.from && d.day <= v.to)
    if (!own.length) continue
    out.push(
      ...detectBudgetDrift(
        { daily_minor: v.daily_minor, currency: v.currency },
        { budget: { daily_minor: v.daily_minor, currency: v.currency } },
        { days: own, currency: own[0].currency }
      )
    )
  }
  const uncovered = days.some(
    (d) => d.amount_minor > 0 && !versions.some((v) => d.day >= v.from && d.day <= v.to)
  )
  if (uncovered) {
    out.push({
      code: "spend_over_budget",
      severity: "critical",
      suggested_state: "paused",
      exception_kind: "budget_overrun",
    })
  }
  // One finding per code is enough for the caller.
  return out.filter((f, i) => out.findIndex((g) => g.code === f.code) === i)
}
