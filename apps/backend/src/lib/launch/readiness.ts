import {
  READINESS_CHECKS,
  type Market,
  type ReadinessCheckId,
  type ReadinessInputs,
  type ReadinessResult,
  type StorePrice,
} from "./types"

/**
 * Launch readiness (product-lifecycle.md section 7.2): what 7.1 leaves to the
 * launch package. A pure function of inputs the caller collected; `unknown`
 * is never ready, and input order never changes a result.
 */

const ready = (check_id: ReadinessCheckId): ReadinessResult => ({
  check_id,
  status: "ready",
  reason: null,
})
const notReady = (
  check_id: ReadinessCheckId,
  reason: string
): ReadinessResult => ({ check_id, status: "not_ready", reason })
const unknown = (
  check_id: ReadinessCheckId,
  reason: string
): ReadinessResult => ({ check_id, status: "unknown", reason })

/** A known yes/no; anything else (null, missing) is unknown evidence. */
function flag(
  check_id: ReadinessCheckId,
  value: unknown,
  readyWhen: boolean,
  reasons: { not_ready: string; unknown: string }
): ReadinessResult {
  if (typeof value !== "boolean") return unknown(check_id, reasons.unknown)
  return value === readyWhen
    ? ready(check_id)
    : notReady(check_id, reasons.not_ready)
}

/** Distinct non-empty strings of a list, or null when it is not a list. */
function distinct<T extends string>(list: unknown): T[] | null {
  if (!Array.isArray(list)) return null
  return [
    ...new Set(list.filter((x): x is T => typeof x === "string" && x !== "")),
  ]
}

/** A positive amount in integer minor units, as a decimal string. */
const isAmount = (v: unknown): boolean =>
  typeof v === "string" && /^[1-9][0-9]*$/.test(v)

const isValidPrice = (p: StorePrice): boolean =>
  isAmount(p.amount) &&
  p.currency === "eur" &&
  typeof p.tax_inclusive === "boolean"

const priceKey = (variant_id: string, market: string) =>
  `${variant_id}\u0000${market}`

function shippingOption(i: ReadinessInputs, markets: Market[] | null) {
  const id = "shipping_option"
  if (!markets || markets.length === 0) return unknown(id, "markets_unknown")
  const covered = distinct<Market>(i.shipping_option_markets)
  if (!covered) return unknown(id, "shipping_options_unknown")
  return markets.every((m) => covered.includes(m))
    ? ready(id)
    : notReady(id, "shipping_option_missing")
}

function noOpenDuplicate(i: ReadinessInputs) {
  const id = "no_open_duplicate"
  const n = i.open_duplicate_matches
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0)
    return unknown(id, "duplicate_matches_unknown")
  return n === 0 ? ready(id) : notReady(id, "open_duplicate_match")
}

/**
 * A store price for every variant and market (D-032 item 2): exactly one
 * valid row per pair. Two different rows for one pair are ambiguous, because
 * picking one would depend on input order. Reason precedence: invalid, then
 * ambiguous, then missing. Rows of other variants or markets
 * are not this check's concern.
 */
function storePricesComplete(i: ReadinessInputs, markets: Market[] | null) {
  const id = "store_prices_complete"
  const variants = distinct<string>(i.variant_ids)
  if (!variants || variants.length === 0) return unknown(id, "variants_unknown")
  if (!markets || markets.length === 0) return unknown(id, "markets_unknown")
  if (!Array.isArray(i.prices)) return unknown(id, "store_prices_unknown")

  const rows = new Map<string, StorePrice[]>()
  for (const p of i.prices) {
    if (!p || typeof p !== "object") return unknown(id, "store_prices_unknown")
    const key = priceKey(p.variant_id, p.market)
    rows.set(key, [...(rows.get(key) ?? []), p])
  }

  const same = (a: StorePrice, b: StorePrice) =>
    a.amount === b.amount &&
    a.currency === b.currency &&
    a.tax_inclusive === b.tax_inclusive
  // Look at every pair, then report by a fixed precedence, so the order of
  // variants and markets never changes the reason.
  let missing = false
  let invalid = false
  let ambiguous = false
  for (const v of variants)
    for (const m of markets) {
      const found = rows.get(priceKey(v, m)) ?? []
      if (found.length === 0) missing = true
      else if (!found.every(isValidPrice)) invalid = true
      else if (!found.every((p) => same(p, found[0]))) ambiguous = true
    }
  if (invalid) return notReady(id, "store_price_invalid")
  if (ambiguous) return notReady(id, "store_price_ambiguous")
  if (missing) return notReady(id, "store_price_missing")
  return ready(id)
}

/** One result per check, in the order of `READINESS_CHECKS`. */
export function readiness(i: ReadinessInputs): ReadinessResult[] {
  const markets = distinct<Market>(i.markets)
  const store = i.store ?? null
  const results: Record<ReadinessCheckId, ReadinessResult> = {
    stock_fresh: flag("stock_fresh", i.stock_fresh, true, {
      not_ready: "stock_stale",
      unknown: "stock_freshness_unknown",
    }),
    cost_fresh: flag("cost_fresh", i.cost_fresh, true, {
      not_ready: "cost_stale",
      unknown: "cost_freshness_unknown",
    }),
    shipping_option: shippingOption(i, markets),
    no_open_duplicate: noOpenDuplicate(i),
    store_setup: flag("store_setup", i.store_setup_ok, true, {
      not_ready: "store_misconfigured",
      unknown: "store_setup_unknown",
    }),
    store_restarted: flag("store_restarted", store?.restart_required, false, {
      not_ready: "restart_required",
      unknown: "store_unknown",
    }),
    publication_enabled: flag(
      "publication_enabled",
      store?.publication_enabled,
      true,
      { not_ready: "publication_disabled", unknown: "store_unknown" }
    ),
    store_prices_complete: storePricesComplete(i, markets),
  }
  return READINESS_CHECKS.map((c) => results[c])
}

/**
 * Whether a package with these results may be submitted: every check present
 * and `ready`. A missing, duplicated or unknown check is never ready.
 */
export function isLaunchReady(results: readonly ReadinessResult[]): boolean {
  if (results.length !== READINESS_CHECKS.length) return false
  return READINESS_CHECKS.every(
    (c) =>
      results.filter((r) => r.check_id === c).length === 1 &&
      results.find((r) => r.check_id === c)?.status === "ready"
  )
}
