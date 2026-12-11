import {
  buildInputs as normaliseRows,
  eurPriceBasis,
  toMinor,
} from "../../research/inputs"
import { RESEARCH_V1 } from "../../research/rules"
import { DEFAULT_PRICE_ALERT_THRESHOLD_BP } from "../../supplier/sync/ports"
import { isBlank, stripInvisible } from "../rules/helpers"
import {
  LOCALES,
  MARKETS,
  type ImageFact,
  type Locale,
  type Market,
  type ValidationInputs,
} from "../types"
import { catalogueHash, priceHash, type CatalogueView } from "./hash"
import type {
  RawPrice,
  RawPromotion,
  RawShippingOption,
  RawValidation,
  StoreContext,
} from "./ports"

/**
 * Stored rows to `ValidationInputs` (product-lifecycle.md sections 7.1 and
 * 7.2). Pure. A gap stays null or absent and is never filled with a default.
 */

/** Shipping option type code that only the demo seed creates (seed-demo.ts). */
export const DEMO_SHIPPING_TYPE_CODE = "demo-test"

/** Every URL a customer can see: the gallery and all thumbnails. */
export const imageUrls = (raw: RawValidation): string[] => [
  ...new Set(
    [
      ...(raw.product?.image_urls ?? []),
      raw.product?.thumbnail,
      ...(raw.product?.variants ?? []).map((v) => v.thumbnail),
    ].filter((u): u is string => !!u)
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

type ShownText = {
  locale: Locale
  field: string
  /** What the customer reads: the translation, else the base text. */
  text: string | null
  /** A Dutch customer reads the German base text, or nothing at all. */
  untranslated: boolean
}

/** Subtitle, option texts and variant titles; the rules match on `field`. */
function shownTexts(raw: RawValidation): ShownText[] {
  const p = raw.product
  if (!p) return []
  const places: [
    field: string,
    id: string,
    key: string,
    base: string | null,
  ][] = [
    ["subtitle", p.id, "subtitle", p.subtitle],
    ...p.options.flatMap((o): typeof places => [
      [`option.${o.id}.title`, o.id, "title", o.title],
      ...o.values.map((v): (typeof places)[number] => [
        `option.${o.id}.value.${v.id}`,
        v.id,
        "value",
        v.value,
      ]),
    ]),
    ...p.variants.map((v): (typeof places)[number] => [
      `variant.${v.id}.title`,
      v.id,
      "title",
      v.title,
    ]),
  ]
  return LOCALES.flatMap((locale) =>
    places.map(([field, id, key, base]) => {
      const own = translated(raw, locale, id, key, base)
      return {
        locale,
        field,
        text: own ?? base,
        untranslated: locale === "nl-NL" && !isBlank(base) && isBlank(own),
      }
    })
  )
}

const otherTexts = (raw: RawValidation): ValidationInputs["other_texts"] =>
  shownTexts(raw).flatMap(({ locale, field, text }) =>
    text === null || isBlank(text) ? [] : [{ locale, field, text }]
  )

/** How a shopper tells two texts apart. */
const readsAs = (s: string) =>
  stripInvisible(s).normalize("NFC").trim().toLowerCase()

/**
 * Option title to value per variant, in the base text or as shown in a
 * locale. Two options that read the same leave every variant without options
 * there: they cannot be told apart, and keeping one of them would hide it.
 * `content.variant_options` then reports the variants.
 */
function optionsOf(
  raw: RawValidation,
  locale: Locale | null
): (variant_id: string) => Record<string, string> {
  const p = raw.product
  if (!p) return () => ({})
  const shown = (id: string, key: string, base: string) =>
    (locale && translated(raw, locale, id, key, base)) ?? base
  const titles = new Map(
    p.options.map((o) => [o.id, shown(o.id, "title", o.title)])
  )
  const clear = new Set([...titles.values()].map(readsAs)).size === titles.size
  const byVariant = new Map(
    p.variants.map((v) => [
      v.id,
      clear
        ? Object.fromEntries(
            v.options.map((o) => [
              titles.get(o.option_id) ?? o.option_id,
              shown(o.value_id, "value", o.value),
            ])
          )
        : {},
    ])
  )
  return (id) => byVariant.get(id) ?? {}
}

/** Categories the storefront can show. */
const categoryIds = (raw: RawValidation): string[] =>
  (raw.product?.categories ?? [])
    .filter((c) => c.is_active && !c.is_internal)
    .map((c) => c.id)

export function catalogueView(raw: RawValidation): CatalogueView {
  const p = raw.product
  const options = optionsOf(raw, null)
  return {
    content: contentOf(raw),
    other_texts: otherTexts(raw),
    thumbnail: p?.thumbnail ?? null,
    image_urls: p?.image_urls ?? [],
    options: (p?.options ?? []).map((o) => ({
      title: o.title,
      values: o.values.map((v) => v.value),
    })),
    variants: (p?.variants ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      thumbnail: v.thumbnail,
      options: options(v.id),
    })),
    category_ids: categoryIds(raw),
  }
}

/** The lowest amount, as Medusa picks between equal candidates; null when one is unreadable. */
function lowest(prices: RawPrice[]): string | null {
  const minors = prices.map((p) => toMinor(p.amount))
  if (minors.some((m) => m === null)) return null
  return (minors as string[]).reduce((a, b) => (BigInt(b) < BigInt(a) ? b : a))
}

/** The shop sells 1 to 10 items of a variant per cart line. */
const MAX_LINE_QUANTITY = 10

const isRegionRule = (r: RawPrice["rules"][number]) =>
  r.attribute === "region_id" && r.operator === "eq"

/** Only the region may decide: no price list, quantity or other condition. */
const isPlain = (p: RawPrice) =>
  !p.price_list_id &&
  p.min_quantity === null &&
  p.max_quantity === null &&
  p.rules_count === p.rules.length &&
  p.rules.length <= 1 &&
  p.rules.every(isRegionRule)

/**
 * EUR prices that could reach a customer of the region, plain or not. A list
 * for customer groups counts too: a guest cart carries the customer found by
 * its email, with that customer's groups, in Medusa's pricing context.
 */
const reaching = (prices: RawPrice[], region_id: string) =>
  prices.filter(
    (p) =>
      p.currency_code === "eur" &&
      (p.min_quantity ?? 1) <= MAX_LINE_QUANTITY &&
      (p.max_quantity ?? 1) >= 1 &&
      !p.rules.some((r) => isRegionRule(r) && r.value !== region_id)
  )

/** Applies now or will: only a draft or an ended list does not. */
const isLive = (p: RawPrice, now: Date) =>
  !p.price_list ||
  (p.price_list.status !== "draft" &&
    (p.price_list.ends_at === null || !(new Date(p.price_list.ends_at) < now)))

/** The region's own price, else the currency price; null when unreadable. */
function plainPrice(
  reach: RawPrice[]
): { amount_minor: string; regional: boolean } | null {
  const plain = reach.filter(isPlain)
  const regional = plain.filter((p) => p.rules.length > 0)
  const used = regional.length ? regional : plain
  const amount_minor = used.length ? lowest(used) : null
  return amount_minor === null
    ? null
    : { amount_minor, regional: regional.length > 0 }
}

const eurRegion = (raw: RawValidation, market: Market) =>
  raw.regions.find(
    (r) => r.countries.includes(market) && r.currency_code === "eur"
  )

const iso = (d: string | Date | null) => d && new Date(d).toISOString()

/** The store's markets, else every market. */
const marketsFor = (raw: RawValidation): readonly Market[] =>
  raw.store ? [raw.store.market] : MARKETS

type Basis = (regional: boolean, region_id: string) => boolean | null

/** Medusa applies the region's preference to region prices only. */
function basisOf(raw: RawValidation): Basis {
  const preference = (attribute: string, value: string): boolean | null =>
    raw.price_preferences.find(
      (p) => p.attribute === attribute && p.value === value
    )?.is_tax_inclusive ?? null
  const eurBasis = preference("currency_code", "eur")
  return (regional, region_id) =>
    eurPriceBasis(
      eurBasis,
      regional ? [preference("region_id", region_id)] : []
    )
}

/** A row as the price hash and the details store it. */
const otherRow = (variant_id: string, market: Market, p: RawPrice) => ({
  variant_id,
  market,
  ...p,
  amount: String(p.amount),
  price_list: p.price_list && {
    ...p.price_list,
    starts_at: iso(p.price_list.starts_at),
    ends_at: iso(p.price_list.ends_at),
  },
})

/**
 * The EUR price every customer of a market pays, and the rows that could
 * replace it. Medusa prefers a price list, then the price with the most
 * matching rules, so a pair with another live price is left out and the checks
 * block. Promotions are read separately (`automaticPromotionIds`).
 */
function marketPrices(raw: RawValidation): {
  prices: ValidationInputs["prices"]
  other: object[]
} {
  if (raw.store) return storePrices(raw, raw.store)
  const basis = basisOf(raw)
  const prices: ValidationInputs["prices"] = []
  const other: object[] = []
  for (const market of MARKETS) {
    const region = eurRegion(raw, market)
    if (!region) continue
    for (const v of raw.product?.variants ?? []) {
      const reach = reaching(v.prices, region.id)
      const others = reach.filter((p) => !isPlain(p))
      for (const p of others) other.push(otherRow(v.id, market, p))
      const plain = plainPrice(reach)
      if (!plain || others.some((p) => isLive(p, raw.now))) continue
      prices.push({
        variant_id: v.id,
        market,
        price: { currency: "EUR", amount_minor: plain.amount_minor },
        includes_vat: basis(plain.regional, region.id),
      })
    }
  }
  return { prices, other }
}

const CHANNEL_RULE = "sales_channel_id"

/**
 * A list whose rules name only other sales channels: it never prices a cart
 * of this store, because every cart carries its store's channel (section 7.2).
 */
const otherStoresOnly = (p: RawPrice, channel: string) =>
  !!p.price_list?.rules.some(
    (r) =>
      r.attribute === CHANNEL_RULE &&
      (r.values?.length ?? 0) > 0 &&
      !r.values!.includes(channel)
  )

/**
 * A row of the store's own list, shaped as section 7.2 allows: an active
 * `override` list in force now with the single rule `sales_channel_id =
 * [channel]`, and a row without quantities and at most a region rule.
 * Anything else in that list is an other price, which blocks.
 */
function isOwn(p: RawPrice, store: StoreContext, now: Date): boolean {
  const list = p.price_list
  if (p.price_list_id !== store.price_list_id || !list) return false
  const [rule] = list.rules
  return (
    list.type === "override" &&
    list.status === "active" &&
    (list.starts_at === null || !(new Date(list.starts_at) > now)) &&
    (list.ends_at === null || new Date(list.ends_at) > now) &&
    list.rules_count === 1 &&
    list.rules.length === 1 &&
    rule.attribute === CHANNEL_RULE &&
    rule.values?.length === 1 &&
    rule.values[0] === store.sales_channel_id &&
    p.min_quantity === null &&
    p.max_quantity === null &&
    p.rules_count === p.rules.length &&
    p.rules.length <= 1 &&
    p.rules.every(isRegionRule)
  )
}

/**
 * Prices of one store (section 7.2): the store's own list decides, never the
 * general price (D-032 item 2). Lists of other stores never reach its carts
 * and are left out entirely, so their changes do not touch this store's
 * hash. Every other live list, tier or rule blocks as in section 7.1, and so
 * does a price that Medusa calculates differently for the store's channel
 * and the market's region.
 */
function storePrices(
  raw: RawValidation,
  store: StoreContext
): { prices: ValidationInputs["prices"]; other: object[] } {
  const basis = basisOf(raw)
  const prices: ValidationInputs["prices"] = []
  const other: object[] = []
  const market = store.market
  const region = eurRegion(raw, market)
  if (!region) return { prices, other }
  for (const v of raw.product?.variants ?? []) {
    const reach = reaching(v.prices, region.id).filter(
      (p) => !otherStoresOnly(p, store.sales_channel_id)
    )
    const own = reach.filter((p) => isOwn(p, store, raw.now))
    const others = reach.filter((p) => !isPlain(p) && !isOwn(p, store, raw.now))
    for (const p of others) other.push(otherRow(v.id, market, p))
    const regional = own.filter((p) => p.rules.length > 0)
    const used = regional.length ? regional : own
    const amount_minor = used.length ? lowest(used) : null
    if (amount_minor === null || others.some((p) => isLive(p, raw.now)))
      continue
    const calc = (raw.calculated ?? []).find(
      (c) => c.variant_id === v.id && c.market === market
    )
    if (
      !calc ||
      calc.price_list_id !== store.price_list_id ||
      String(calc.currency_code).toLowerCase() !== "eur" ||
      toMinor(calc.amount) !== amount_minor
    ) {
      other.push({
        variant_id: v.id,
        market,
        calculated: calc
          ? {
              price_list_id: calc.price_list_id,
              currency_code: String(calc.currency_code).toLowerCase(),
              amount: String(calc.amount),
            }
          : null,
      })
      continue
    }
    prices.push({
      variant_id: v.id,
      market,
      price: { currency: "EUR", amount_minor },
      includes_vat: basis(regional.length > 0, region.id),
    })
  }
  return { prices, other }
}

const PRODUCT_ID_ATTRIBUTES = ["items.product.id", "items.product_id"]

/**
 * Could lower what a customer pays for the product, now or later. Like a price
 * list, only a draft, an inactive promotion or an ended campaign does not.
 * A shipping promotion lowers no item price, and the margin counts no shipping
 * charge. Medusa needs every target rule to match, so one rule that names
 * other products only rules the product out; any other condition counts as
 * met.
 */
function couldApply(p: RawPromotion, product_id: string, now: Date): boolean {
  if (p.status === "draft" || p.status === "inactive") return false
  if (p.campaign_ends_at !== null && new Date(p.campaign_ends_at) < now)
    return false
  if (p.target_type === "shipping_methods") return false
  return !(
    p.target_type === "items" &&
    p.target_rules.some(
      (r) =>
        PRODUCT_ID_ATTRIBUTES.includes(r.attribute) &&
        (r.operator === "eq" || r.operator === "in") &&
        !r.values.includes(product_id)
    )
  )
}

const automaticPromotionIds = (raw: RawValidation): string[] =>
  raw.promotions
    .filter((p) => couldApply(p, raw.link.product_id ?? "", raw.now))
    .map((p) => p.id)

const STORE_RULES: Record<string, string> = {
  enabled_in_store: "true",
  is_return: "false",
}

/**
 * Offered to every shop customer, as `listShippingOptionsForCartWorkflow`
 * lists it: through the storefront's sales channel and without any condition
 * on the cart. Stricter than Medusa on purpose: no pickup, no disabled
 * provider and no price that only the provider can calculate.
 */
const isOffered = (o: RawShippingOption): boolean =>
  o.in_storefront_channel &&
  o.fulfillment_set_type !== null &&
  o.fulfillment_set_type !== "pickup" &&
  o.provider_enabled === true &&
  o.price_type === "flat" &&
  o.rules.every(
    (r) => r.operator === "eq" && STORE_RULES[r.attribute] === String(r.value)
  )

/** Markets it delivers to with an EUR price for that market's region. */
const shippingMarkets = (raw: RawValidation, o: RawShippingOption): Market[] =>
  marketsFor(raw).filter((m) => {
    const region = eurRegion(raw, m)
    const price =
      region && o.countries.includes(m)
        ? plainPrice(reaching(o.prices, region.id))
        : null
    return price !== null && BigInt(price.amount_minor) >= 0n
  })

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
  const { prices, other } = marketPrices(raw)
  const automatic_promotion_ids = automaticPromotionIds(raw)
  const baseOptions = optionsOf(raw, null)
  const germanOptions = optionsOf(raw, "de-DE")
  const dutchOptions = optionsOf(raw, "nl-NL")

  return {
    link_id: raw.link.id,
    product_id: raw.link.product_id ?? "",
    ...(raw.store && {
      store_id: raw.store.id,
      markets: [raw.store.market],
    }),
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
    automatic_promotion_ids,
    catalogue_hash: catalogueHash(view),
    // A promotion that starts to apply changes the hash, so the run expires.
    price_hash: priceHash(
      prices,
      [
        ...other,
        ...automatic_promotion_ids.map((promotion_id) => ({ promotion_id })),
      ],
      raw.store?.id ?? null
    ),
    category_ids: view.category_ids,
    variants: (raw.product?.variants ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      manage_inventory: v.manage_inventory,
      allow_backorder: v.allow_backorder,
      options: baseOptions(v.id),
      shown_options: {
        "de-DE": germanOptions(v.id),
        "nl-NL": dutchOptions(v.id),
      },
    })),
    content: view.content,
    other_texts: view.other_texts,
    untranslated: shownTexts(raw)
      .filter((t) => t.untranslated)
      .map(({ locale, field }) => ({ locale, field })),
    images,
    storefront_image_hosts: raw.image_hosts,
    prices,
    shipping_options: raw.shipping_options.filter(isOffered).flatMap((o) =>
      shippingMarkets(raw, o).map((market) => ({
        market,
        id: o.id,
        is_demo: o.type_code === DEMO_SHIPPING_TYPE_CODE,
      }))
    ),
    // A store's run reads its own market's costs only.
    cost_inputs: raw.cost_inputs
      .filter((c) => marketsFor(raw).includes(c.market))
      .map((c) => ({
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
