import { createHash } from "node:crypto"
import type { Attestation, CostInput, Locale, ValidationInputs } from "../types"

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
  image_urls: string[]
  options: { title: string; values: string[] }[]
  variants: {
    id: string
    sku: string | null
    options: Record<string, string>
  }[]
  category_ids: string[]
  /**
   * The other texts the storefront shows: subtitle (product list and page),
   * options (product page) and variant titles (cart and order status).
   */
  other_texts: Record<Locale, OtherTexts>
}

export type OtherTexts = {
  subtitle: string | null
  options: { id: string; title: string; values: string[] }[]
  variants: { id: string; title: string | null }[]
}

export const catalogueHash = (c: CatalogueView): string =>
  hashOf({
    content: c.content,
    image_urls: unordered(c.image_urls),
    options: unordered(
      c.options.map((o) => ({ title: o.title, values: unordered(o.values) }))
    ),
    variants: unordered(
      c.variants.map((v) => ({ id: v.id, sku: v.sku, options: v.options }))
    ),
    category_ids: unordered(c.category_ids),
    other_texts: Object.fromEntries(
      Object.entries(c.other_texts).map(([locale, t]) => [
        locale,
        {
          subtitle: t.subtitle,
          options: unordered(
            t.options.map((o) => ({ ...o, values: unordered(o.values) }))
          ),
          variants: unordered(t.variants),
        },
      ])
    ),
  })

export const priceHash = (prices: ValidationInputs["prices"]): string =>
  hashOf(unordered(prices))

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
 * Everything the rules read, except the clock: `now`, image `checked_at` and
 * observation times. Whether an observation time exists does count, because
 * the provenance check reads that.
 */
export function inputHash(i: ValidationInputs): string {
  const { now: _now, ...rest } = i
  void _now
  return hashOf({
    ...rest,
    link: {
      ...i.link,
      quarantine: i.link.quarantine && unordered(i.link.quarantine),
    },
    research: i.research && {
      ...i.research,
      disqualifiers: unordered(i.research.disqualifiers),
    },
    // `supplier.runs` is newest first, so its order has a meaning.
    open_match_ids: unordered(i.open_match_ids),
    pending_cost_alert_ids: unordered(i.pending_cost_alert_ids),
    category_ids: unordered(i.category_ids),
    storefront_image_hosts: unordered(i.storefront_image_hosts),
    supplier_variants: unordered(
      i.supplier_variants.map((v) => ({
        ...v,
        stock_observed_at: v.stock_observed_at !== null,
        cost_observed_at: v.cost_observed_at !== null,
      }))
    ),
    variants: unordered(i.variants),
    images: unordered(i.images.map((m) => ({ ...m, checked_at: undefined }))),
    prices: unordered(i.prices),
    shipping_options: unordered(i.shipping_options),
    cost_inputs: unordered(i.cost_inputs),
    attestations: unordered(i.attestations),
  })
}
