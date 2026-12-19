/**
 * Personal-data retention periods (AG-011-05, docs/operations/data-retention.md).
 * Pure values; the cleanup job reads them and the module methods enforce them.
 * Periods are in days and can be shortened (never lengthened past the legal
 * maximum) through environment variables. Orders, payments, refunds, invoices
 * and the finance ledger are legal bookkeeping records (NL: 7 years, DE: 10
 * years) and are never deleted by a job; only the order e-mail address is
 * anonymised after the fiscal period (G5, below).
 */
import { MARKETS, type Market } from "../validation/types"

export const DAY_MS = 24 * 60 * 60 * 1000

export type RetentionPolicy = {
  /** Contact-form reply address (intake_contact.email), from creation. */
  contact_email_days: number
  /** Customer message text of a resolved/closed support case, from last update. */
  support_inbound_days: number
  /** Free text of a privacy request (privacy_request.details), from decision. */
  privacy_details_days: number
  /**
   * Stored Stripe webhook body of a closed dead letter (replayed or
   * superseded), from its last update (B170-01). The order, payment and
   * ledger rows are the bookkeeping record; this copy only served the replay.
   */
  webhook_letter_closed_days: number
  /** Same body of a dead letter nobody replayed (pending), from last update. */
  webhook_letter_open_days: number
}

export const DEFAULT_POLICY: RetentionPolicy = {
  contact_email_days: 365,
  support_inbound_days: 730,
  privacy_details_days: 365,
  webhook_letter_closed_days: 30,
  webhook_letter_open_days: 90,
}

/** Hard floors: shorter values are ignored so a typo cannot wipe live cases. */
export const MIN_DAYS = 30

const ENV: Record<keyof RetentionPolicy, string> = {
  contact_email_days: "RETENTION_CONTACT_EMAIL_DAYS",
  support_inbound_days: "RETENTION_SUPPORT_INBOUND_DAYS",
  privacy_details_days: "RETENTION_PRIVACY_DETAILS_DAYS",
  webhook_letter_closed_days: "RETENTION_WEBHOOK_LETTER_CLOSED_DAYS",
  webhook_letter_open_days: "RETENTION_WEBHOOK_LETTER_OPEN_DAYS",
}

/** DATA_RETENTION: off (default), dry (count only, delete nothing) or on. */
export type RetentionMode = "off" | "dry" | "on"

export function retentionMode(
  env: Record<string, string | undefined> = process.env
): RetentionMode {
  const v = (env.DATA_RETENTION ?? "").trim().toLowerCase()
  return v === "on" || v === "dry" ? v : "off"
}

/** Throws when a period is not a whole number of days of at least MIN_DAYS. */
export function assertPolicy(p: Partial<Record<string, number>>): void {
  for (const [k, v] of Object.entries(p))
    if (!Number.isInteger(v) || (v as number) < MIN_DAYS)
      throw new Error(`retention_policy_invalid:${k}`)
}

export function policyFromEnv(
  env: Record<string, string | undefined> = process.env,
  warn: (variable: string) => void = () => {}
): RetentionPolicy {
  const out = { ...DEFAULT_POLICY }
  for (const k of Object.keys(ENV) as (keyof RetentionPolicy)[]) {
    const raw = env[ENV[k]]
    if (raw === undefined || raw === "") continue
    const n = Number(raw)
    // Only a whole number of days between the floor and the default applies.
    if (Number.isInteger(n) && n >= MIN_DAYS && n <= DEFAULT_POLICY[k])
      out[k] = n
    else warn(ENV[k])
  }
  return out
}

/** Rows older than this are due. */
export const cutoff = (now: Date, days: number): Date =>
  new Date(now.getTime() - days * DAY_MS)

/**
 * GDPR decision G5 (B124-07, docs/operations/data-retention.md "GDPR decisions G2 and G5"): the
 * e-mail address on an order is kept for the fiscal retention period and
 * anonymised by the retention job after it. The period is set per market
 * (coordinator decision 2026-12-12 23:36Z, B126-07): 10 years for every
 * market until the accountant confirms otherwise (NL bookkeeping is 7, DE is
 * 10; the longer one applies while unsure). The job runs over all orders, so
 * it uses the longest period of any market (FISCAL_RETENTION_YEARS).
 * RETENTION_ORDER_EMAIL_YEARS may only lengthen it (up to MAX), never shorten.
 */
export const FISCAL_RETENTION_YEARS_BY_MARKET: Readonly<
  Record<Market, number>
> = { nl: 10, de: 10 }
export const FISCAL_RETENTION_YEARS = Math.max(
  ...MARKETS.map((m) => FISCAL_RETENTION_YEARS_BY_MARKET[m])
)
export const MAX_FISCAL_RETENTION_YEARS = 30

export function fiscalYearsFromEnv(
  env: Record<string, string | undefined> = process.env,
  warn: (variable: string) => void = () => {}
): number {
  const raw = env.RETENTION_ORDER_EMAIL_YEARS
  if (raw === undefined || raw === "") return FISCAL_RETENTION_YEARS
  const n = Number(raw)
  if (
    Number.isInteger(n) &&
    n >= FISCAL_RETENTION_YEARS &&
    n <= MAX_FISCAL_RETENTION_YEARS
  )
    return n
  warn("RETENTION_ORDER_EMAIL_YEARS")
  return FISCAL_RETENTION_YEARS
}

/**
 * Orders created and last changed before this instant are past the fiscal
 * period. The period runs from the end of the calendar year of the order
 * (NL/DE bookkeeping rule), so the cutoff is 1 January (UTC) of the year
 * `years` before the current one: with 10 years, an order of any day in 2026
 * becomes due on 1 January 2037.
 */
export const fiscalCutoff = (now: Date, years: number): Date =>
  new Date(Date.UTC(now.getUTCFullYear() - years, 0, 1))

export type RetentionCounts = {
  contacts_erased: number
  support_messages_redacted: number
  privacy_details_cleared: number
  order_emails_anonymised: number
  webhook_letters_redacted: number
}
