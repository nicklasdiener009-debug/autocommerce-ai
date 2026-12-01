import { ASSUMPTION_KEYS, type AssumptionKey } from "./types"
import type {
  AssumptionInput,
  FinishedRunStatus,
  OfferInput,
  QualityComponentRow,
  ResearchInputs,
  SourceRef,
  StockState,
} from "./types"
import type { ResearchRules } from "./rules"

/**
 * Builds scorer inputs from stored PROMPT-004 rows, Medusa price facts and
 * operator assumptions (product-lifecycle.md section 5.2, "Inputs"). Pure:
 * the loading is in medusa.ts. Nothing here guesses a value; anything not
 * stored stays null and becomes `unknown` in the scorer.
 */

/** Defaults of the PROMPT-004 quality rules (supplier quality/refresh.ts). */
export const DEFAULT_STOCK_MAX_AGE_MINUTES = 1440
export const DEFAULT_COST_MAX_AGE_MINUTES = 10080

export type RawLink = {
  id: string
  supplier_id: string
  product_id: string | null
  content_hash?: string | null
  last_result?: string | null
  quarantine?: unknown
  last_run_id?: string | null
  variants?: unknown
}

export type RawQuality = {
  id?: string | null
  score: number | null
  rules_version: string
  components: unknown
  computed_at: string | Date
}

export type RawSupplier = {
  status: string
  mapping?: {
    stock_max_age_minutes?: number
    cost_max_age_minutes?: number
  } | null
}

export type RawRun = {
  id?: string
  status: string
  finished_at?: string | Date | null
  started_at?: string | Date | null
}

/** `supplier_offer` row fields used by research. */
export type RawOffer = {
  external_variant_id: string
  variant_id?: string | null
  stock_state?: string | null
  stock_observed_at?: string | Date | null
  stock_stale?: boolean | null
  cost_currency?: string | null
  cost_amount_minor?: string | null
  cost_includes_vat?: boolean | null
  cost_status?: string | null
  cost_observed_at?: string | Date | null
}

/** A stored row by id and the time of its fact (created_at). */
export type RawRef = { id: string; at: string | Date | null }

export type RawAssumption = {
  id: string
  key: string
  value: string
  entered_by: string
  entered_at: string | Date
}

export type RawResearchData = {
  candidate: {
    id: string
    link_id: string
    supplier_id: string
    product_id: string
  }
  link: RawLink
  quality: RawQuality | null
  supplier: RawSupplier
  runs: RawRun[]
  offers: RawOffer[]
  cost_history_rows: number
  /** Newest cost history row of the candidate's offers (source reference). */
  cost_history_latest?: RawRef | null
  open_cost_alerts: number
  /** The open price alerts counted in `open_cost_alerts`. */
  open_cost_alert_refs?: RawRef[]
  prices: { variant_id: string; currency_code: string; amount: unknown }[]
  price_includes_vat: boolean | null
  assumptions: RawAssumption[]
  duplicate: ResearchInputs["duplicate"]
  now: Date
}

const iso = (d: string | Date | null | undefined): string | null => {
  if (d == null) return null
  const t = new Date(d)
  return Number.isFinite(t.getTime()) ? t.toISOString() : null
}

const STOCK: readonly StockState[] = [
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
]
const COST_STATUS = ["valid", "invalid", "missing", "stale"] as const
const FINISHED: readonly FinishedRunStatus[] = [
  "succeeded",
  "partial",
  "failed",
]

/** Quarantine is stored as a list of codes; anything else non-empty still counts. */
export function quarantineCodes(q: unknown): string[] | null {
  if (q == null) return null
  if (Array.isArray(q)) {
    const codes = q.map((c) =>
      typeof c === "string"
        ? c
        : typeof (c as any)?.code === "string"
          ? (c as any).code
          : "quarantined"
    )
    return codes.length ? codes : null
  }
  if (typeof q === "object" && Object.keys(q as object).length === 0)
    return null
  return ["quarantined"]
}

function qualityComponents(c: unknown): QualityComponentRow[] | null {
  if (!Array.isArray(c)) return null
  return c.map((x) => ({
    rule: String((x as any)?.rule ?? ""),
    weight: (x as any)?.weight,
    result: (x as any)?.result,
  }))
}

/**
 * Medusa stores amounts in major units (BigNumber, e.g. 19.99 EUR). The
 * research layer works in integer cents: only amounts with at most two
 * decimals convert; anything else is left out (unknown), never rounded.
 */
export function toMinor(amount: unknown): string | null {
  const raw =
    amount && typeof amount === "object" && "value" in (amount as object)
      ? String((amount as { value: unknown }).value)
      : typeof amount === "number" || typeof amount === "string"
        ? String(amount)
        : null
  if (raw === null) return null
  const m = /^([0-9]{1,15})(?:\.([0-9]{1,2})0*)?$/.exec(raw.trim())
  if (!m) return null
  const cents = (m[2] ?? "").padEnd(2, "0")
  return (BigInt(m[1]) * 100n + BigInt(cents)).toString()
}

/**
 * VAT basis of operator-set EUR prices: the EUR currency price preference,
 * unless an EUR region has its own tax-inclusive preference that disagrees,
 * which makes the basis unknown (margin then reports `vat_basis_mismatch`).
 */
export function eurPriceBasis(
  currencyPref: boolean | null,
  regionPrefs: (boolean | null | undefined)[]
): boolean | null {
  if (currencyPref === null) return null
  return regionPrefs.some((r) => typeof r === "boolean" && r !== currencyPref)
    ? null
    : currencyPref
}

export function buildInputs(
  raw: RawResearchData,
  rules: ResearchRules
): ResearchInputs {
  const runRows = [...raw.runs]
    .filter((r): r is RawRun & { status: FinishedRunStatus } =>
      (FINISHED as readonly string[]).includes(r.status)
    )
    .sort((a, b) => {
      const ta = iso(a.finished_at) ?? iso(a.started_at) ?? ""
      const tb = iso(b.finished_at) ?? iso(b.started_at) ?? ""
      return ta < tb ? 1 : ta > tb ? -1 : 0
    })
    .slice(
      0,
      Math.max(
        rules.reliability_window_runs,
        rules.disqualify.failed_runs_in_a_row
      )
    )
  const runs = runRows.map((r) => r.status)
  const run_refs: SourceRef[] = runRows.map((r) => ({
    table: "supplier_sync_run",
    id: r.id ?? "",
    at: iso(r.finished_at) ?? iso(r.started_at),
  }))
  const ref = (table: string, r: RawRef): SourceRef => ({
    table,
    id: r.id,
    at: iso(r.at),
  })

  const offers: OfferInput[] = raw.offers.map((o) => ({
    external_variant_id: o.external_variant_id,
    variant_id: o.variant_id ?? null,
    stock_state: (STOCK as readonly string[]).includes(o.stock_state ?? "")
      ? (o.stock_state as StockState)
      : null,
    stock_observed_at: iso(o.stock_observed_at),
    stock_stale: o.stock_stale ?? null,
    cost:
      o.cost_currency && o.cost_amount_minor != null
        ? {
            currency: o.cost_currency,
            amount_minor: String(o.cost_amount_minor),
          }
        : null,
    cost_includes_vat: o.cost_includes_vat ?? null,
    cost_status: (COST_STATUS as readonly string[]).includes(
      o.cost_status ?? ""
    )
      ? (o.cost_status as OfferInput["cost_status"])
      : null,
    cost_observed_at: iso(o.cost_observed_at),
  }))

  const prices = raw.prices.flatMap((p) => {
    const minor = toMinor(p.amount)
    return minor === null
      ? []
      : [
          {
            variant_id: p.variant_id,
            currency: String(p.currency_code).toUpperCase(),
            amount_minor: minor,
          },
        ]
  })

  const assumptions: AssumptionInput[] = raw.assumptions
    .filter((a) => (ASSUMPTION_KEYS as readonly string[]).includes(a.key))
    .map((a) => ({
      id: a.id,
      key: a.key as AssumptionKey,
      value: a.value,
      entered_by: a.entered_by,
      entered_at: iso(a.entered_at) ?? "",
    }))

  return {
    candidate_id: raw.candidate.id,
    link_id: raw.candidate.link_id,
    supplier_id: raw.candidate.supplier_id,
    product_id: raw.candidate.product_id,
    now: raw.now.toISOString(),
    link: {
      content_hash: raw.link.content_hash ?? null,
      last_result: raw.link.last_result ?? null,
      quarantine: quarantineCodes(raw.link.quarantine),
    },
    quality: raw.quality
      ? {
          id: raw.quality.id ?? null,
          score: raw.quality.score,
          rules_version: raw.quality.rules_version,
          components: qualityComponents(raw.quality.components),
          computed_at: iso(raw.quality.computed_at) ?? "",
        }
      : null,
    supplier: {
      status: raw.supplier.status,
      runs,
      run_refs,
      stock_max_age_minutes:
        raw.supplier.mapping?.stock_max_age_minutes ??
        DEFAULT_STOCK_MAX_AGE_MINUTES,
      cost_max_age_minutes:
        raw.supplier.mapping?.cost_max_age_minutes ??
        DEFAULT_COST_MAX_AGE_MINUTES,
    },
    offers,
    cost_history_rows: raw.cost_history_rows,
    cost_history_latest: raw.cost_history_latest
      ? ref("supplier_cost_history", raw.cost_history_latest)
      : null,
    open_cost_alerts: raw.open_cost_alerts,
    open_cost_alert_refs: (raw.open_cost_alert_refs ?? [])
      .map((r) => ref("supplier_price_alert", r))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    prices,
    price_includes_vat: raw.price_includes_vat,
    assumptions,
    duplicate: raw.duplicate,
  }
}
