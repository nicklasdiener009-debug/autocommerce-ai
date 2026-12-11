import { canonicalJson, hashOf } from "../validation/run/hash"
import type { EvidenceInputs, PackagePrice } from "./types"

/**
 * Evidence hash of a launch package (product-lifecycle.md section 7.2): the
 * hash approvals carry and publication recomputes. SHA-256 over canonical
 * JSON, in the style of `validation/run/hash.ts`; the order of price rows
 * never changes it.
 */

const priceFields = (p: PackagePrice) => ({
  variant_id: p.variant_id,
  market: p.market,
  amount: p.amount,
  currency: p.currency,
  tax_inclusive: p.tax_inclusive,
  margin_bp: p.margin_bp,
})

/** The list in an order that depends on its content only. */
const unordered = <T>(list: readonly T[]): T[] =>
  list
    .map((x) => [canonicalJson(x), x] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, x]) => x)

export const evidenceHash = (e: EvidenceInputs): string =>
  hashOf({
    store_id: e.store_id,
    link_id: e.link_id,
    validation_run_id: e.validation_run_id,
    prices: unordered(e.prices.map(priceFields)),
    catalogue_hash: e.catalogue_hash,
  })
