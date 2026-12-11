import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { DEFAULT_TARGETS } from "../../../modules/catalogue-import/lib/state"
import { parseImageHosts } from "../../../modules/catalogue-import/lib/validate"
import { PRODUCT_RESEARCH_MODULE } from "../../../modules/product-research"
import {
  PRODUCT_VALIDATION_MODULE,
  type ProductValidationModuleService,
} from "../../../modules/product-validation"
import { SUPPLIER_MODULE } from "../../../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
import { StoreLaunchError } from "../../../modules/store-launch/errors"
import { ruleValues } from "../../../modules/store-launch/rules"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
} from "../../../modules/store-launch/setup"
import type StoreLaunchModuleService from "../../../modules/store-launch/service"
import type { StoreProfile } from "../../launch/types"
import {
  containerLifecycle,
  containerSource,
  moduleStore,
} from "../../research/medusa"
import { RESEARCH_V1 } from "../../research/rules"
import { medusaLock } from "../../supplier/orchestrator/lock"
import { linkView } from "../../supplier/orchestrator/wiring"
import { createImageChecker } from "../images"
import { LOCALES } from "../types"
import { ValidationError } from "./run"
import type {
  CalculatedPrice,
  RawPrice,
  RawProduct,
  RawPromotion,
  RawShippingOption,
  RawValidation,
  StoreContext,
  StorePort,
  ValidationDeps,
  ValidationSource,
} from "./ports"

/**
 * Wiring of the validation ports to the real modules. The source only reads;
 * the research loader is reused for the link, its quality score, supplier
 * runs and offers.
 */

const ALL = { take: null }

const num = (v: unknown): number | null => (v == null ? null : Number(v))

const priceOf = (p: any): RawPrice => ({
  currency_code: String(p.currency_code).toLowerCase(),
  amount: p.amount,
  price_list_id: p.price_list_id ?? null,
  price_list: p.price_list
    ? {
        type: p.price_list.type ?? null,
        status: p.price_list.status,
        starts_at: p.price_list.starts_at ?? null,
        ends_at: p.price_list.ends_at ?? null,
        rules_count: Number(p.price_list.rules_count ?? 0),
        rules: (p.price_list.price_list_rules ?? []).map((r: any) => ({
          attribute: r.attribute,
          values: ruleValues(r.value),
        })),
      }
    : null,
  min_quantity: num(p.min_quantity),
  max_quantity: num(p.max_quantity),
  rules_count: Number(p.rules_count ?? 0),
  rules: (p.price_rules ?? []).map((r: any) => ({
    attribute: r.attribute,
    operator: r.operator ?? "eq",
    value: r.value,
  })),
})

const PRODUCT_FIELDS = [
  "id",
  "title",
  "subtitle",
  "description",
  "thumbnail",
  "images.url",
  "categories.id",
  "categories.is_active",
  "categories.is_internal",
  "options.id",
  "options.title",
  "options.values.id",
  "options.values.value",
  "shipping_profile.id",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.thumbnail",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "variants.options.id",
  "variants.options.value",
  "variants.options.option_id",
  "variants.price_set.id",
]

const SHIPPING_FIELDS = [
  "id",
  "price_type",
  "type.code",
  "rules.attribute",
  "rules.operator",
  "rules.value",
  "service_zone.geo_zones.type",
  "service_zone.geo_zones.country_code",
  "service_zone.fulfillment_set.id",
  "service_zone.fulfillment_set.type",
  "provider.is_enabled",
  "prices.*",
  "prices.price_rules.*",
]

function productOf(p: any, prices: Map<string, RawPrice[]>): RawProduct {
  return {
    id: p.id,
    title: p.title ?? null,
    subtitle: p.subtitle ?? null,
    description: p.description ?? null,
    thumbnail: p.thumbnail ?? null,
    image_urls: (p.images ?? []).map((i: any) => i.url),
    categories: (p.categories ?? []).map((c: any) => ({
      id: c.id,
      is_active: c.is_active === true,
      is_internal: c.is_internal !== false,
    })),
    options: (p.options ?? []).map((o: any) => ({
      id: o.id,
      title: o.title,
      values: (o.values ?? []).map((v: any) => ({ id: v.id, value: v.value })),
    })),
    variants: (p.variants ?? []).map((v: any) => ({
      id: v.id,
      title: v.title ?? null,
      sku: v.sku ?? null,
      thumbnail: v.thumbnail ?? null,
      manage_inventory: v.manage_inventory === true,
      // Unknown counts as allowed, which the check refuses.
      allow_backorder: v.allow_backorder !== false,
      options: (v.options ?? []).map((o: any) => ({
        option_id: o.option_id,
        value_id: o.id,
        value: o.value,
      })),
      prices: prices.get(v.price_set?.id) ?? [],
    })),
  }
}

/** Everything a translation row can belong to. */
const translatedIds = (p: RawProduct): string[] => [
  p.id,
  ...p.variants.map((v) => v.id),
  ...p.options.flatMap((o) => [o.id, ...o.values.map((v) => v.id)]),
]

export function containerValidationSource(
  container: MedusaContainer
): ValidationSource {
  const r = (k: string) => container.resolve(k) as any
  const research = containerSource(container)

  async function supplierOf(id: string): Promise<RawValidation["supplier"]> {
    try {
      const s = await r(SUPPLIER_MODULE).getSupplier(id)
      return {
        status: s.status,
        health: s.health,
        stock_max_age_minutes: s.mapping?.stock_max_age_minutes,
        cost_max_age_minutes: s.mapping?.cost_max_age_minutes,
        price_alert_threshold_bp: s.mapping?.price_alert_threshold_bp,
      }
    } catch (e) {
      if ((e as { code?: unknown })?.code === "not_found") return null
      throw e
    }
  }

  async function scoreOf(link_id: string): Promise<RawValidation["score"]> {
    const store = moduleStore(r(PRODUCT_RESEARCH_MODULE))
    const [c] = await store.listCandidates(
      { link_ids: [link_id] },
      { skip: 0, take: 1 }
    )
    return c ? ((await store.latestScores([c.id])).get(c.id) ?? null) : null
  }

  async function openMatches(link_id: string): Promise<string[]> {
    const rows = await r(SUPPLIER_CATALOGUE_MODULE).listSupplierMatchCandidates(
      {
        $or: [{ link_a_id: link_id }, { link_b_id: link_id }],
        status: "proposed",
      },
      ALL
    )
    return rows.map((m: any) => m.id)
  }

  /** Alerts without a `pending` cost only inform; the new cost is in use. */
  async function pendingAlerts(
    supplier_id: string,
    external_variant_ids: string[]
  ): Promise<string[]> {
    if (!external_variant_ids.length) return []
    const rows = await r(SUPPLIER_OFFER_MODULE).listSupplierPriceAlerts(
      {
        supplier_id,
        external_variant_id: external_variant_ids,
        status: "open",
      },
      ALL
    )
    return rows.filter((a: any) => a.pending).map((a: any) => a.id)
  }

  /**
   * Every price row per price set. Read from the price table: Medusa leaves
   * price list prices out of `price_set.prices`.
   */
  async function variantPrices(product: any): Promise<Map<string, RawPrice[]>> {
    const sets: string[] = (product.variants ?? [])
      .map((v: any) => v.price_set?.id)
      .filter(Boolean)
    const out = new Map<string, RawPrice[]>()
    if (!sets.length) return out
    const rows = await r(Modules.PRICING).listPrices(
      { price_set_id: sets },
      {
        relations: ["price_rules", "price_list", "price_list.price_list_rules"],
        take: null,
      }
    )
    for (const p of rows)
      out.set(p.price_set_id, [...(out.get(p.price_set_id) ?? []), priceOf(p)])
    return out
  }

  /** Automatic promotions, which Medusa applies to a cart unasked. */
  async function automaticPromotions(): Promise<RawPromotion[]> {
    const rows = await r(Modules.PROMOTION).listPromotions(
      { is_automatic: true },
      {
        relations: [
          "campaign",
          "application_method",
          "application_method.target_rules",
          "application_method.target_rules.values",
        ],
        take: null,
      }
    )
    return rows.map((p: any) => ({
      id: p.id,
      status: p.status ?? null,
      target_type: p.application_method?.target_type ?? null,
      campaign_ends_at: p.campaign?.ends_at ?? null,
      target_rules: (p.application_method?.target_rules ?? []).map(
        (t: any) => ({
          attribute: t.attribute,
          operator: t.operator,
          values: (t.values ?? []).map((v: any) => String(v.value)),
        })
      ),
    }))
  }

  /**
   * Fulfilment sets a storefront cart can use, found as Medusa does: sales
   * channel, its stock locations, their sets. Products are sold through the
   * import's target channel; an unknown or ambiguous name gives no set.
   */
  async function storefrontSets(
    store: StoreContext | null
  ): Promise<Set<string>> {
    // A store sells through its own channel (section 7.2).
    const channels = await r(Modules.SALES_CHANNEL).listSalesChannels(
      store
        ? { id: store.sales_channel_id }
        : {
            name:
              process.env.CATALOGUE_IMPORT_SALES_CHANNEL ||
              DEFAULT_TARGETS.salesChannel,
          }
    )
    if (channels.length !== 1 || channels[0].is_disabled) return new Set()
    const { data } = await r(ContainerRegistrationKeys.QUERY).graph({
      entity: "sales_channel",
      fields: ["stock_locations.fulfillment_sets.id"],
      filters: { id: channels[0].id },
    })
    return new Set(
      (data[0]?.stock_locations ?? []).flatMap((l: any) =>
        (l?.fulfillment_sets ?? []).map((s: any) => s?.id).filter(Boolean)
      )
    )
  }

  async function shippingOptions(
    shipping_profile_id: string | undefined,
    store: StoreContext | null
  ): Promise<RawShippingOption[]> {
    if (!shipping_profile_id) return []
    const [sets, { data }] = await Promise.all([
      storefrontSets(store),
      r(ContainerRegistrationKeys.QUERY).graph({
        entity: "shipping_option",
        fields: SHIPPING_FIELDS,
        filters: { shipping_profile_id },
      }),
    ])
    return data.map((o: any) => ({
      id: o.id,
      type_code: o.type?.code ?? null,
      rules: (o.rules ?? []).map((x: any) => ({
        attribute: x.attribute,
        operator: x.operator,
        value: x.value,
      })),
      countries: (o.service_zone?.geo_zones ?? [])
        .filter((g: any) => g.type === "country")
        .map((g: any) => g.country_code),
      in_storefront_channel: sets.has(o.service_zone?.fulfillment_set?.id),
      fulfillment_set_type: o.service_zone?.fulfillment_set?.type ?? null,
      provider_enabled: o.provider?.is_enabled ?? null,
      price_type: o.price_type ?? null,
      prices: (o.prices ?? []).map(priceOf),
    }))
  }

  /**
   * What Medusa calculates per variant for the store's channel and its
   * market's EUR region; a market without one EUR region gets no row.
   */
  async function calculatedPrices(
    product: any,
    store: StoreContext,
    regions: { id: string; currency_code: string; countries: string[] }[]
  ): Promise<CalculatedPrice[]> {
    const region = regions.find(
      (x) => x.currency_code === "eur" && x.countries.includes(store.market)
    )
    const variants: { id: string; set: string }[] = (product?.variants ?? [])
      .filter((v: any) => v.price_set?.id)
      .map((v: any) => ({ id: v.id, set: v.price_set.id }))
    if (!region || !variants.length) return []
    const rows = await r(Modules.PRICING).calculatePrices(
      { id: variants.map((v) => v.set) },
      {
        context: {
          currency_code: "eur",
          region_id: region.id,
          sales_channel_id: store.sales_channel_id,
        },
      }
    )
    const bySet = new Map<string, any>(rows.map((x: any) => [x.id, x]))
    return variants.flatMap((v) => {
      const c = bySet.get(v.set)
      return c && c.calculated_amount != null
        ? [
            {
              variant_id: v.id,
              market: store.market,
              amount: c.calculated_amount,
              currency_code: String(c.currency_code ?? ""),
              price_list_id: c.calculated_price?.price_list_id ?? null,
            },
          ]
        : []
    })
  }

  return {
    async findLink(link_id) {
      const [l] = await r(SUPPLIER_CATALOGUE_MODULE).listSupplierProductLinks(
        { id: link_id },
        { take: 1, select: ["id", "product_id"] }
      )
      return l ? { product_id: l.product_id ?? null } : null
    },
    async load(link_id, store = null) {
      const now = new Date()
      // The loader only reads the two IDs of a candidate.
      const facts = (
        await research.loadFacts(
          [
            {
              id: link_id,
              link_id,
              product_id: "",
              supplier_id: "",
              status: "evaluated",
              duplicate_of: null,
              created_from_run_id: null,
              created_at: now.toISOString(),
            },
          ],
          RESEARCH_V1
        )
      ).get(link_id)
      if (!facts) return null
      const { link, quality, runs, offers } = facts
      const { variants } = linkView(link)

      const query = r(ContainerRegistrationKeys.QUERY)
      const row = link.product_id
        ? (
            await query.graph({
              entity: "product",
              fields: PRODUCT_FIELDS,
              filters: { id: link.product_id },
            })
          ).data[0]
        : undefined
      const product = row ? productOf(row, await variantPrices(row)) : null
      const validation = r(
        PRODUCT_VALIDATION_MODULE
      ) as ProductValidationModuleService
      const [
        supplier,
        score,
        open_match_ids,
        pending_cost_alert_ids,
        promotions,
        translations,
        regions,
        price_preferences,
        shipping_options,
        cost_inputs,
        attestations,
      ] = await Promise.all([
        supplierOf(link.supplier_id),
        scoreOf(link_id),
        openMatches(link_id),
        pendingAlerts(
          link.supplier_id,
          variants.map((v) => v.external_variant_id)
        ),
        automaticPromotions(),
        product
          ? r(Modules.TRANSLATION).listTranslations(
              {
                reference_id: translatedIds(product),
                locale_code: [...LOCALES],
              },
              ALL
            )
          : [],
        r(Modules.REGION).listRegions({}, { ...ALL, relations: ["countries"] }),
        r(Modules.PRICING).listPricePreferences(
          { attribute: ["currency_code", "region_id"] },
          ALL
        ),
        shippingOptions((row as any)?.shipping_profile?.id, store),
        validation.latestCostInputs(link_id),
        validation.latestAttestations(link_id),
      ])
      const regionRows = regions.map((x: any) => ({
        id: x.id,
        currency_code: String(x.currency_code).toLowerCase(),
        countries: (x.countries ?? []).map((c: any) => c.iso_2),
      }))
      return {
        now,
        store,
        calculated: store ? await calculatedPrices(row, store, regionRows) : [],
        link,
        supplier_variants: variants.map((v) => ({
          external_variant_id: v.external_variant_id,
          variant_id: v.variant_id ?? null,
          sku: v.sku ?? null,
          gtin: v.gtin ?? null,
          raw_identifiers: v.raw_identifiers ?? null,
        })),
        quality,
        runs,
        offers,
        supplier,
        score,
        open_match_ids,
        pending_cost_alert_ids,
        promotions,
        product,
        translations: translations.map((t: any) => ({
          reference_id: t.reference_id,
          locale_code: t.locale_code,
          translations: t.translations ?? null,
        })),
        regions: regionRows,
        price_preferences: price_preferences.map((p: any) => ({
          attribute: p.attribute,
          value: p.value ?? null,
          is_tax_inclusive: p.is_tax_inclusive ?? null,
        })),
        shipping_options,
        cost_inputs,
        attestations,
        image_hosts: parseImageHosts(process.env.CATALOGUE_IMAGE_HOSTS),
      }
    },
  }
}

const contextOf = (s: StoreProfile): StoreContext => ({
  id: s.id,
  sales_channel_id: s.sales_channel_id,
  price_list_id: s.price_list_id,
  market: s.market,
})

/** Store errors keep their code and status. */
const asValidationError = (e: unknown): unknown =>
  e instanceof StoreLaunchError && (e.status === 404 || e.status === 409)
    ? new ValidationError(e.code, e.status, e.message)
    : e

/** Stores from `store_launch`; a run needs one that passes its setup check. */
export function containerStorePort(container: MedusaContainer): StorePort {
  return {
    async forRun(store_id) {
      try {
        return contextOf(await storeSetup(container).checkStore(store_id))
      } catch (e) {
        throw asValidationError(e)
      }
    },
    async find(store_id) {
      try {
        return contextOf(
          await container
            .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
            .getStore(store_id)
        )
      } catch (e) {
        if (e instanceof StoreLaunchError && e.status === 404) return null
        throw e
      }
    },
  }
}

export function containerValidationDeps(
  container: MedusaContainer
): ValidationDeps {
  return {
    source: containerValidationSource(container),
    stores: containerStorePort(container),
    store: container.resolve<ProductValidationModuleService>(
      PRODUCT_VALIDATION_MODULE
    ),
    lifecycle: containerLifecycle(container),
    lock: medusaLock(container),
    checkImages: createImageChecker(),
  }
}
