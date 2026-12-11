import type { SupplierVariantInput } from "../types"
import { blocked, isFresh, outcome, sorted, type Rule } from "./helpers"

/** Stage 7: inventory. Supplier stock is `supplier_reported`. */

export const inventoryManaged: Rule = (i) => {
  if (i.variants.length === 0) return blocked("No variants to check.")
  const unmanaged = i.variants
    .filter((v) => !v.manage_inventory)
    .map((v) => v.id)
  if (unmanaged.length > 0)
    return outcome(
      "failed",
      "verified",
      "A variant does not track stock in Medusa.",
      { variants: sorted(unmanaged) }
    )
  const backorder = i.variants.filter((v) => v.allow_backorder).map((v) => v.id)
  return backorder.length > 0
    ? outcome("failed", "verified", "A variant can be sold beyond its stock.", {
        variants: sorted(backorder),
      })
    : outcome("passed", "verified", "Every variant tracks stock in Medusa.")
}

type Stock = "sellable" | "unavailable" | "unknown"

function classify(v: SupplierVariantInput, now: string, maxAge: number): Stock {
  if (v.stock_state === null || v.stock_state === "unknown") return "unknown"
  if (v.stock_stale !== false || !isFresh(v.stock_observed_at, now, maxAge))
    return "unknown"
  return v.stock_state === "in_stock" ? "sellable" : "unavailable"
}

export const inventoryAvailable: Rule = (i) => {
  if (i.supplier_variants.length === 0)
    return blocked("No supplier stock observed.", {
      reason: "no_supplier_variants",
    })
  const states = i.supplier_variants.map((v) => ({
    id: v.external_variant_id,
    stock: classify(v, i.now, i.supplier.stock_max_age_minutes),
  }))
  const ids = (s: Stock) =>
    sorted(states.filter((x) => x.stock === s).map((x) => x.id))
  const details = {
    sellable: ids("sellable"),
    unavailable: ids("unavailable"),
    stale_or_unknown: ids("unknown"),
  }
  if (details.sellable.length > 0)
    return outcome(
      "passed",
      "supplier_reported",
      "At least one variant is in stock with fresh data.",
      details
    )
  if (details.stale_or_unknown.length > 0)
    return blocked("Stock is stale or unknown.", details)
  return outcome(
    "failed",
    "supplier_reported",
    "All variants are unavailable.",
    details
  )
}

export const inventoryAllVariants: Rule = (i) => {
  const notSellable = i.supplier_variants
    .filter(
      (v) => classify(v, i.now, i.supplier.stock_max_age_minutes) !== "sellable"
    )
    .map((v) => v.external_variant_id)
  return i.supplier_variants.length > 0 && notSellable.length === 0
    ? outcome("passed", "supplier_reported", "Every variant is in stock.")
    : outcome(
        "passed_with_warnings",
        "supplier_reported",
        "Some variants are not in stock.",
        {
          not_in_stock: sorted(notSellable),
        }
      )
}
