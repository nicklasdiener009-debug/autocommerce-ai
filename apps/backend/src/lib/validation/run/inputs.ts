import {
  buildInputs as normaliseRows,
  eurPriceBasis,
  toMinor,
} from "../../research/inputs"
import { RESEARCH_V1 } from "../../research/rules"
import { DEFAULT_PRICE_ALERT_THRESHOLD_BP } from "../../supplier/sync/ports"
import {
  MARKETS,
  type ImageFact,
  type Locale,
  type Market,
  type ValidationInputs,
} from "../types"
import {
  catalogueHash,
  priceHash,
  type CatalogueView,
  type OtherTexts,
} from "./hash"
import type { RawPrice, RawShippingOption, RawValidation } from "./ports"

/**
 * Stored rows to `ValidationInputs` (product-lifecycle.md section 7.1).
 * Pure. A gap stays null or absent and is never filled with a default.
 */

/** Shipping option type code that only the demo seed creates (seed-demo.ts). */
export const DEMO_SHIPPING_TYPE_CODE = "demo-test"

/** Every URL a customer can see: the images and the thumbnail. */
export const imageUrls = (raw: RawValidation): string[] => [
  ...new Set(
    [...(raw.product?.image_urls ?? []), raw.product?.thumbnail].filter(
      (u): u is string => !!u
    )
  ),
]

/**
 * The translated text of a field, or null when the Store API shows the base
 * text. Same rule as Medusa 2.23.0 `applyTranslations` (@medusajs/utils): a
 * row replaces a field only with a value of the same type that is not blank,
 * so it never fills a base field that is null.
 */
function translated(
  raw: RawValidation,
  locale: Locale,
  id: string,
  field: string,
  base: string | null
): string | null {
  const row = raw.translations.find(
    (t) => t.reference_id === id && t.locale_code === locale
  )
  const value = row?.translations?.[field]
  return typeof base === "string" &&
    typeof value === "string" &&
    value.trim() !== ""
    ? value
    : null
}

/**
 * Title and description per locale. The base text is German: it counts for
 * de-DE, but a Dutch customer reading it means the Dutch text is missing.
 */
function contentOf(raw: RawValidation): ValidationInputs["content"] {
  const p = raw.product
  if (!p) return { "de-DE": null, "nl-NL": null }
  const text = (locale: Locale, field: "title" | "description") =>
    translated(raw, locale, p.id, field, p[field])
  const hasDutchRow = raw.translations.some(
    (t) => t.reference_id === p.id && t.locale_code === "nl-NL"
  )
  return {
    "de-DE": {
      title: text("de-DE", "title") ?? p.title,
      description: text("de-DE", "description") ?? p.description,
    },
    "nl-NL": hasDutchRow
      ? {
          title: text("nl-NL", "title"),
          description: text("nl-NL", "description"),
        }
      : null,
  }
}

/** As a customer reads them, the base text included where nothing is translated. */
function otherTexts(raw: RawValidation, locale: Locale): OtherTexts {
  const p = raw.product
  if (!p) return { subtitle: null, options: [], variants: [] }
  const shown = <T extends string | null>(
    id: string,
    field: string,
    base: T
  ): T | string => translated(raw, locale, id, field, base) ?? base
  return {
    subtitle: shown(p.id, "subtitle", p.subtitle),
    options: p.options.map((o) => ({
      id: o.id,
      title: shown(o.id, "title", o.title),
      values: o.values.map((v) => shown(v.id, "value", v.value)),
    })),
    variants: p.variants.map((v) => ({
      id: v.id,
      title: shown(v.id, "title", v.title),
    })),
  }
}

export const catalogueView = (raw: RawValidation): CatalogueView => ({
  content: contentOf(raw),
  image_urls: imageUrls(raw),
  options: (raw.product?.options ?? []).map((o) => ({
    title: o.title,
    values: o.values.map((v) => v.value),
  })),
  variants: (raw.product?.variants ?? []).map((v) => ({
    id: v.id,
    sku: v.sku,
    options: v.options,
  })),
  category_ids: raw.product?.category_ids ?? [],
  other_texts: {
    "de-DE": otherTexts(raw, "de-DE"),
    "nl-NL": otherTexts(raw, "nl-NL"),
  },
})

/** The lowest amount, as Medusa picks between equal candidates; null when one is unreadable. */
function lowest(prices: RawPrice[]): string | null {
  const minors = prices.map((p) => toMinor(p.amount))
  if (minors.some((m) => m === null)) return null
  return (minors as string[]).reduce((a, b) => (BigInt(b) < BigInt(a) ? b : a))
}

/**
 * The EUR price one item costs in a market without customer group, price list
 * or promotion: the region's own price, else the currency price. A region
 * price that cannot be read leaves a gap; it never falls back.
 */
function marketPrices(raw: RawValidation): ValidationInputs["prices"] {
  const preference = (attribute: string, value: string): boolean | null =>
    raw.price_preferences.find(
      (p) => p.attribute === attribute && p.value === value
    )?.is_tax_inclusive ?? null
  const eurBasis = preference("currency_code", "eur")
  const out: ValidationInputs["prices"] = []
  for (const market of MARKETS) {
    const region = raw.regions.find((r) => r.countries.includes(market))
    if (region?.currency_code !== "eur") continue
    for (const v of raw.product?.variants ?? []) {
      const base = v.prices.filter(
        (p) =>
          p.currency_code === "eur" &&
          !p.price_list_id &&
          (p.min_quantity ?? 1) <= 1 &&
          (p.max_quantity ?? 1) >= 1
      )
      const regional = base.filter(
        (p) =>
          p.rules_count === 1 &&
          p.rules.length === 1 &&
          p.rules[0].attribute === "region_id" &&
          p.rules[0].operator === "eq" &&
          p.rules[0].value === region.id
      )
      const used = regional.length
        ? regional
        : base.filter((p) => p.rules_count === 0)
      const amount_minor = used.length ? lowest(used) : null
      if (amount_minor === null) continue
      out.push({
        variant_id: v.id,
        market,
        price: { currency: "EUR", amount_minor },
        // Medusa applies the region's preference to region prices only.
        includes_vat: eurPriceBasis(
          eurBasis,
          regional.length ? [preference("region_id", region.id)] : []
        ),
      })
    }
  }
  return out
}

const STORE_RULES: Record<string, string> = {
  enabled_in_store: "true",
  is_return: "false",
}

/** Offered to every shop customer: any other rule makes it conditional. */
const isOffered = (o: RawShippingOption): boolean =>
  o.rules.every(
    (r) => r.operator === "eq" && STORE_RULES[r.attribute] === String(r.value)
  )

const marketsOf = (o: RawShippingOption): Market[] =>
  MARKETS.filter((m) => o.countries.includes(m))

/** A disqualifier without a readable code still counts. */
const disqualifierCode = (d: unknown): string => {
  const code = (d as { code?: unknown } | null)?.code
  return typeof code === "string" && code ? code : "unknown_disqualifier"
}

const at = (d: string | Date | null | undefined) =>
  d == null ? 0 : new Date(d).getTime()

export function buildInputs(
  raw: RawValidation,
  images: ImageFact[]
): ValidationInputs {
  // Research already turns these rows into checked values; only its stored
  // facts are used, so prices, assumptions and duplicates stay empty.
  const rows = normaliseRows(
    {
      candidate: {
        id: raw.link.id,
        link_id: raw.link.id,
        supplier_id: raw.link.supplier_id,
        product_id: raw.link.product_id ?? "",
      },
      link: raw.link,
      quality: raw.quality,
      supplier: { status: raw.supplier?.status ?? "", mapping: raw.supplier },
      // Runs finished at the same moment keep a stable order.
      runs: [...raw.runs].sort(
        (a, b) =>
          at(b.finished_at) - at(a.finished_at) ||
          ((a.id ?? "") < (b.id ?? "") ? 1 : -1)
      ),
      offers: raw.offers,
      cost_history_rows: 0,
      open_cost_alerts: 0,
      prices: [],
      price_includes_vat: null,
      assumptions: [],
      duplicate: null,
      now: raw.now,
    },
    RESEARCH_V1
  )
  const offerOf = new Map(rows.offers.map((o) => [o.external_variant_id, o]))
  const rawOfferOf = new Map(raw.offers.map((o) => [o.external_variant_id, o]))
  const view = catalogueView(raw)
  const prices = marketPrices(raw)

  return {
    link_id: raw.link.id,
    product_id: raw.link.product_id ?? "",
    now: rows.now,
    link: {
      content_hash: rows.link.content_hash,
      quarantine: rows.link.quarantine,
      last_result: rows.link.last_result,
      last_run_id: raw.link.last_run_id ?? null,
    },
    quality_score: rows.quality?.score ?? null,
    research: raw.score && {
      score_id: raw.score.id,
      disqualifiers: raw.score.disqualifiers.map(disqualifierCode),
    },
    open_match_ids: raw.open_match_ids,
    supplier: {
      id: raw.link.supplier_id,
      status: rows.supplier.status,
      health: raw.supplier?.health ?? "unknown",
      runs: rows.supplier.runs,
      stock_max_age_minutes: rows.supplier.stock_max_age_minutes,
      cost_max_age_minutes: rows.supplier.cost_max_age_minutes,
      price_alert_threshold_bp:
        raw.supplier?.price_alert_threshold_bp ??
        DEFAULT_PRICE_ALERT_THRESHOLD_BP,
    },
    supplier_variants: raw.supplier_variants.map((v) => {
      const offer = offerOf.get(v.external_variant_id)
      const rawOffer = rawOfferOf.get(v.external_variant_id)
      return {
        external_variant_id: v.external_variant_id,
        variant_id: v.variant_id,
        sku: v.sku,
        // PROMPT-004 keeps an invalid GTIN only here. Passing it on makes
        // `identity.gtin_valid` fail instead of reading it as absent.
        gtin: v.gtin ?? v.raw_identifiers?.gtin ?? null,
        stock_state: offer?.stock_state ?? null,
        stock_observed_at: offer?.stock_observed_at ?? null,
        stock_stale: offer?.stock_stale ?? null,
        stock_run_id: rawOffer?.stock_run_id ?? null,
        cost_run_id: rawOffer?.cost_run_id ?? null,
        cost: offer?.cost ?? null,
        cost_includes_vat: offer?.cost_includes_vat ?? null,
        cost_status: offer?.cost_status ?? null,
        cost_observed_at: offer?.cost_observed_at ?? null,
      }
    }),
    pending_cost_alert_ids: raw.pending_cost_alert_ids,
    catalogue_hash: catalogueHash(view),
    price_hash: priceHash(prices),
    category_ids: view.category_ids,
    variants: (raw.product?.variants ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      manage_inventory: v.manage_inventory,
      options: v.options,
    })),
    content: view.content,
    images,
    storefront_image_hosts: raw.image_hosts,
    prices,
    shipping_options: raw.shipping_options.filter(isOffered).flatMap((o) =>
      marketsOf(o).map((market) => ({
        market,
        id: o.id,
        is_demo: o.type_code === DEMO_SHIPPING_TYPE_CODE,
      }))
    ),
    cost_inputs: raw.cost_inputs.map((c) => ({
      ...c,
      entered_at: c.entered_at.toISOString(),
    })),
    attestations: raw.attestations.map((a) => ({
      id: a.id,
      kind: a.kind,
      decision: a.decision,
      reason_code: a.reason_code,
      catalogue_hash: a.catalogue_hash,
      decided_by: a.decided_by,
      decided_at: a.decided_at.toISOString(),
    })),
  }
}
