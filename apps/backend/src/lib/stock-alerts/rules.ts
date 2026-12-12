/**
 * Supplier stock alerts (AG-009-09). Pure rules: given the stock evidence of
 * one published variant, say whether it is low or stale. Alert only; nothing
 * here (or in the job) unpublishes a product or changes stock or prices.
 */
export type StockState =
  | "in_stock"
  | "out_of_stock"
  | "backordered"
  | "preorder"
  | "discontinued"
  | "unknown"

export type OfferStock = {
  stock_state: StockState | null
  stock_quantity: number | null
  stock_observed_at: string | Date | null
  stock_stale?: boolean | null
}

export type StockAlertKind = "stock_low" | "stock_stale"

export type StockFinding = {
  kind: StockAlertKind
  severity: "medium" | "high"
  details: Record<string, string | number | null>
}

export type StockAlertConfig = {
  /** Quantity at or below this is low. */
  low_threshold: number
  /** Stock evidence older than this (minutes) is stale. */
  max_age_minutes: number
}

export const DEFAULT_LOW_THRESHOLD = 3
export const DEFAULT_MAX_AGE_MINUTES = 1440

const posInt = (v: string | undefined, fallback: number, min: number) => {
  const n = Number(v)
  return v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= min
    ? n
    : fallback
}

/** The job runs only when SUPPLIER_STOCK_ALERTS_ENABLED is exactly "true" or "1". */
export const stockAlertsEnabled = (env = process.env) =>
  env.SUPPLIER_STOCK_ALERTS_ENABLED === "true" ||
  env.SUPPLIER_STOCK_ALERTS_ENABLED === "1"

export function stockAlertConfig(env = process.env): StockAlertConfig {
  return {
    low_threshold: posInt(
      env.SUPPLIER_STOCK_ALERT_LOW_THRESHOLD,
      DEFAULT_LOW_THRESHOLD,
      0
    ),
    max_age_minutes: posInt(
      env.SUPPLIER_STOCK_ALERT_MAX_AGE_MINUTES,
      DEFAULT_MAX_AGE_MINUTES,
      1
    ),
  }
}

export const stockAlertDedupeKey = (
  store_id: string,
  variant_id: string,
  kind: StockAlertKind
) => `stock_alert:${store_id}:${variant_id}:${kind}`

const ms = (v: string | Date | null) => {
  if (v === null) return null
  const t = v instanceof Date ? v.getTime() : Date.parse(v)
  return Number.isFinite(t) ? t : null
}

const isFresh = (o: OfferStock, now: number, maxMs: number) => {
  if (o.stock_stale === true) return false
  const t = ms(o.stock_observed_at)
  return t !== null && now - t <= maxMs
}

/** Stock a fresh offer can still sell; null when the quantity is unknown. */
const available = (o: OfferStock): number | null => {
  if (o.stock_state === "out_of_stock" || o.stock_state === "discontinued")
    return 0
  if (o.stock_state !== "in_stock") return null
  return o.stock_quantity === null || o.stock_quantity === undefined
    ? null
    : o.stock_quantity
}

/**
 * Findings of one variant over all its supplier offers. No offers: nothing
 * (the variant is not supplier-backed). All offers stale: `stock_stale` only,
 * since stale quantities say nothing about being low. Otherwise `stock_low`
 * when no fresh offer can sell more than the threshold (unknown quantities
 * count as fine: absent evidence is not an alert).
 */
export function evaluateVariantStock(
  offers: OfferStock[],
  config: StockAlertConfig,
  now: Date
): StockFinding[] {
  if (offers.length === 0) return []
  const t = now.getTime()
  const maxMs = config.max_age_minutes * 60000
  const fresh = offers.filter((o) => isFresh(o, t, maxMs))
  if (fresh.length === 0) {
    const newest = Math.max(
      ...offers.map((o) => ms(o.stock_observed_at) ?? -Infinity)
    )
    return [
      {
        kind: "stock_stale",
        severity: "medium",
        details: {
          offers: offers.length,
          max_age_minutes: config.max_age_minutes,
          age_minutes: Number.isFinite(newest)
            ? Math.round((t - newest) / 60000)
            : null,
        },
      },
    ]
  }
  const qty = fresh.map(available)
  if (qty.some((q) => q === null)) return []
  const best = Math.max(...(qty as number[]))
  if (best > config.low_threshold) return []
  return [
    {
      kind: "stock_low",
      severity: best === 0 ? "high" : "medium",
      details: { available: best, threshold: config.low_threshold },
    },
  ]
}
