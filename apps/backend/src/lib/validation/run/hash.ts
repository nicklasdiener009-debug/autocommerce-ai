import { createHash } from "node:crypto"
import { dataNotQuarantined } from "../rules/data"
import { supplierRecentRuns } from "../rules/supplier"
import type { Attestation, CostInput, ValidationInputs } from "../types"

/**
 * Hashes of validation data (product-lifecycle.md section 7.1): sha256 over
 * canonical JSON. Lists whose order has no meaning are sorted first, so the
 * order of database rows never changes a hash.
 */

/** JSON with sorted object keys; undefined members are left out. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>
    const members = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    return `{${members.join(",")}}`
  }
  return JSON.stringify(v ?? null)
}

export const hashOf = (v: unknown): string =>
  createHash("sha256").update(canonicalJson(v), "utf8").digest("hex")

/** The list in an order that depends on its content only. */
const unordered = <T>(list: readonly T[]): T[] =>
  list
    .map((x) => [canonicalJson(x), x] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, x]) => x)

/** What a customer sees of the product, without prices. */
export type CatalogueView = {
  content: ValidationInputs["content"]
  /** Every other text as shown: subtitle, options and variant titles. */
  other_texts: ValidationInputs["other_texts"]
  /** Apart from the gallery: it is the image of the product list. */
  thumbnail: string | null
  image_urls: string[]
  options: { title: string; values: string[] }[]
  variants: {
    id: string
    sku: string | null
    /** Shown in the cart instead of the product's thumbnail. */
    thumbnail: string | null
    options: Record<string, string>
  }[]
  category_ids: string[]
}

export const catalogueHash = (c: CatalogueView): string =>
  hashOf({
    content: c.content,
    other_texts: unordered(c.other_texts),
    thumbnail: c.thumbnail,
    image_urls: unordered(c.image_urls),
    options: unordered(
      c.options.map((o) => ({ title: o.title, values: unordered(o.values) }))
    ),
    variants: unordered(c.variants),
    category_ids: unordered(c.category_ids),
  })

/**
 * The prices customers get, and the rows that could replace them: changing,
 * adding or activating one changes the hash. Each price row carries its
 * market, variant, amount, currency and VAT basis; a store run adds its store
 * (section 7.2), so a change in one store never expires another. A run
 * without a store keeps the PROMPT-006 hash.
 */
export const priceHash = (
  prices: ValidationInputs["prices"],
  other_prices: readonly object[],
  store_id: string | null = null
): string =>
  hashOf({
    ...(store_id !== null && { store_id }),
    prices: unordered(prices),
    other: unordered(other_prices),
  })

/** How each variant is sold and which supplier variant it stands for. */
export const setupHash = (
  i: Pick<ValidationInputs, "variants" | "supplier_variants">
): string =>
  hashOf({
    variants: unordered(
      i.variants.map((v) => ({
        id: v.id,
        manage_inventory: v.manage_inventory,
        allow_backorder: v.allow_backorder,
      }))
    ),
    mapping: unordered(
      i.supplier_variants.map((v) => ({
        external_variant_id: v.external_variant_id,
        variant_id: v.variant_id,
      }))
    ),
  })

/** Entered values only: entering the same value again changes nothing. */
export const costInputsHash = (rows: readonly CostInput[]): string =>
  hashOf(
    unordered(
      rows.map((r) => ({
        link_id: r.link_id,
        market: r.market,
        kind: r.kind,
        value: r.value,
      }))
    )
  )

/**
 * The decisions that count now: for the current content, the latest per kind
 * (product-lifecycle.md section 7.1). A decision on other content is history;
 * it neither replaces nor hides one on the current content.
 */
export function currentAttestations<
  T extends Pick<Attestation, "id" | "kind" | "catalogue_hash"> & {
    decided_at: string | Date
  },
>(rows: readonly T[], catalogue_hash: string): T[] {
  const time = (r: T) => new Date(r.decided_at).getTime()
  const latest = new Map<string, T>()
  for (const r of rows) {
    if (r.catalogue_hash !== catalogue_hash) continue
    const seen = latest.get(r.kind)
    // Same order as the storage: time, then ID.
    if (
      !seen ||
      time(r) > time(seen) ||
      (time(r) === time(seen) && r.id > seen.id)
    )
      latest.set(r.kind, r)
  }
  return [...latest.values()]
}

/** Decisions that count now only: repeating one changes nothing. */
export const attestationsHash = (
  rows: readonly Attestation[],
  catalogue_hash: string
): string =>
  hashOf(
    unordered(
      currentAttestations(rows, catalogue_hash).map((r) => ({
        kind: r.kind,
        decision: r.decision,
        catalogue_hash: r.catalogue_hash,
      }))
    )
  )

/**
 * Everything the rules read, except what a supplier sync changes without
 * changing the product: the clock, image `checked_at`, observation times, run
 * IDs, the import result and the list of recent runs. What the rules make of
 * those still counts: whether a time or run ID exists, and the outcome of the
 * import and recent-runs checks.
 */
export function inputHash(i: ValidationInputs): string {
  const { now: _now, ...rest } = i
  void _now
  return hashOf({
    ...rest,
    link: {
      ...i.link,
      quarantine: i.link.quarantine && unordered(i.link.quarantine),
      last_run_id: i.link.last_run_id !== null,
      last_result: dataNotQuarantined(i).status,
    },
    research: i.research && {
      ...i.research,
      disqualifiers: unordered(i.research.disqualifiers),
    },
    supplier: { ...i.supplier, runs: supplierRecentRuns(i).status },
    open_match_ids: unordered(i.open_match_ids),
    pending_cost_alert_ids: unordered(i.pending_cost_alert_ids),
    automatic_promotion_ids: unordered(i.automatic_promotion_ids),
    category_ids: unordered(i.category_ids),
    storefront_image_hosts: unordered(i.storefront_image_hosts),
    supplier_variants: unordered(
      i.supplier_variants.map((v) => ({
        ...v,
        stock_observed_at: v.stock_observed_at !== null,
        cost_observed_at: v.cost_observed_at !== null,
        stock_run_id: v.stock_run_id !== null,
        cost_run_id: v.cost_run_id !== null,
      }))
    ),
    variants: unordered(i.variants),
    other_texts: unordered(i.other_texts),
    untranslated: unordered(i.untranslated),
    images: unordered(i.images.map((m) => ({ ...m, checked_at: undefined }))),
    prices: unordered(i.prices),
    shipping_options: unordered(i.shipping_options),
    cost_inputs: unordered(i.cost_inputs),
    attestations: unordered(i.attestations),
  })
}
