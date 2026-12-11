import { StoreRegistryError } from "./errors"
import {
  convert,
  isSupportedCurrency,
  selectRate,
  type ConversionRounding,
} from "../currency"

/**
 * Cross-store reporting with comparability rules (brief deliverable 6).
 * Stores are compared only in one currency: a store in the reporting
 * currency is taken as it is; any other store is converted with a selected,
 * fresh rate whose version and source are printed next to the value. No rate
 * or a stale rate makes that store `unknown` and leaves it out of the total;
 * a stale rate is never substituted (contract 9.1).
 */
export type EvidenceLabel =
  "actual" | "estimated" | "pending" | "incomplete" | "simulated" | "unknown"

export type StoreFigure = {
  store_id: string
  currency: string
  revenue_minor: number
  order_count: number
  label: EvidenceLabel
}

export type ReportRow = StoreFigure & {
  reporting:
    | {
        comparable: true
        amount_minor: number
        currency: string
        label: EvidenceLabel
        rate: {
          version: string
          source: string
          rate_ppm: number
          rounding: ConversionRounding
        } | null
      }
    | {
        comparable: false
        label: "unknown"
        reason: "rate_missing" | "rate_stale" | "unsupported_currency"
      }
}

export type CrossStoreReport = {
  reporting_currency: string
  rows: ReportRow[]
  total: {
    amount_minor: number
    currency: string
    order_count: number
    stores: number
    label: EvidenceLabel
  }
  excluded_store_ids: string[]
}

const RANK: EvidenceLabel[] = [
  "actual",
  "estimated",
  "pending",
  "incomplete",
  "simulated",
  "unknown",
]
/** The weakest label of a set: a total is only as good as its worst part. */
const weakest = (labels: EvidenceLabel[]): EvidenceLabel =>
  labels.reduce<EvidenceLabel>(
    (w, l) => (RANK.indexOf(l) > RANK.indexOf(w) ? l : w),
    "actual"
  )

const isSimulatedSource = (source: string) =>
  /^(simulation|sim|mock)\b/i.test(source)

export function crossStoreReport(
  figures: readonly StoreFigure[],
  opts: {
    reporting_currency: string
    rates: readonly unknown[]
    now: Date
    max_age_s: number
    rounding: ConversionRounding
  }
): CrossStoreReport {
  const to = opts.reporting_currency
  if (!isSupportedCurrency(to))
    throw new StoreRegistryError(
      "invalid_request",
      400,
      "unsupported reporting currency"
    )
  const rows: ReportRow[] = figures.map((f) => {
    if (
      !Number.isSafeInteger(f.revenue_minor) ||
      !Number.isSafeInteger(f.order_count)
    )
      throw new StoreRegistryError(
        "invalid_figure",
        409,
        "a store figure is not an integer"
      )
    if (!isSupportedCurrency(f.currency))
      return {
        ...f,
        reporting: {
          comparable: false,
          label: "unknown",
          reason: "unsupported_currency",
        },
      }
    if (f.currency === to)
      return {
        ...f,
        reporting: {
          comparable: true,
          amount_minor: f.revenue_minor,
          currency: to,
          label: f.label,
          rate: null,
        },
      }
    const picked = selectRate(
      opts.rates,
      f.currency,
      to,
      opts.now,
      opts.max_age_s
    )
    if ("error" in picked)
      return {
        ...f,
        reporting: {
          comparable: false,
          label: "unknown",
          reason: picked.error,
        },
      }
    const r = convert(
      f.revenue_minor,
      f.currency,
      to,
      picked.rate,
      { rounding: opts.rounding, max_age_s: opts.max_age_s },
      opts.now
    )
    if ("error" in r)
      return {
        ...f,
        reporting: { comparable: false, label: "unknown", reason: r.error },
      }
    const rateLabel: EvidenceLabel = isSimulatedSource(picked.rate.source)
      ? "simulated"
      : "estimated"
    return {
      ...f,
      reporting: {
        comparable: true,
        amount_minor: r.amount_minor,
        currency: to,
        label: weakest([f.label, rateLabel]),
        rate: {
          version: r.rate_version,
          source: picked.rate.source,
          rate_ppm: r.rate_ppm,
          rounding: r.rounding,
        },
      },
    }
  })
  const used = rows.filter((r) => r.reporting.comparable)
  let amount = 0
  let orders = 0
  for (const r of used) {
    amount += (r.reporting as { amount_minor: number }).amount_minor
    orders += r.order_count
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(orders))
      throw new StoreRegistryError(
        "total_overflow",
        409,
        "the report total is out of range"
      )
  }
  return {
    reporting_currency: to,
    rows,
    total: {
      amount_minor: amount,
      currency: to,
      order_count: orders,
      stores: used.length,
      label: used.length
        ? weakest(used.map((r) => r.reporting.label))
        : "unknown",
    },
    excluded_store_ids: rows
      .filter((r) => !r.reporting.comparable)
      .map((r) => r.store_id),
  }
}
