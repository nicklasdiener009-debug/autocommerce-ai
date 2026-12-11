import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { parseImageHosts } from "../../../modules/catalogue-import/lib/validate"
import { PRODUCT_RESEARCH_MODULE } from "../../../modules/product-research"
import {
  PRODUCT_VALIDATION_MODULE,
  type ProductValidationModuleService,
} from "../../../modules/product-validation"
import { SUPPLIER_MODULE } from "../../../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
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
import type {
  RawPrice,
  RawProduct,
  RawShippingOption,
  RawValidation,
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
  "options.id",
  "options.title",
  "options.values.id",
  "options.values.value",
  "shipping_profile.id",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.manage_inventory",
  "variants.options.value",
  "variants.options.option_id",
  "variants.price_set.prices.amount",
  "variants.price_set.prices.currency_code",
  "variants.price_set.prices.min_quantity",
  "variants.price_set.prices.max_quantity",
  "variants.price_set.prices.price_list_id",
  "variants.price_set.prices.rules_count",
  "variants.price_set.prices.price_rules.attribute",
  "variants.price_set.prices.price_rules.operator",
  "variants.price_set.prices.price_rules.value",
]

function productOf(p: any): RawProduct {
  const titleOf = new Map<string, string>(
    (p.options ?? []).map((o: any) => [o.id, o.title])
  )
  return {
    id: p.id,
    title: p.title ?? null,
    subtitle: p.subtitle ?? null,
    description: p.description ?? null,
    thumbnail: p.thumbnail ?? null,
    image_urls: (p.images ?? []).map((i: any) => i.url),
    category_ids: (p.categories ?? []).map((c: any) => c.id),
    options: (p.options ?? []).map((o: any) => ({
      id: o.id,
      title: o.title,
      values: (o.values ?? []).map((v: any) => ({ id: v.id, value: v.value })),
    })),
    variants: (p.variants ?? []).map((v: any) => ({
      id: v.id,
      title: v.title ?? null,
      sku: v.sku ?? null,
      manage_inventory: v.manage_inventory === true,
      options: Object.fromEntries(
        (v.options ?? []).map((o: any) => [
          titleOf.get(o.option_id) ?? o.option_id,
          o.value,
        ])
      ),
      prices: (v.price_set?.prices ?? []).map(priceOf),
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

  async function shippingOptions(
    shipping_profile_id: string | undefined
  ): Promise<RawShippingOption[]> {
    if (!shipping_profile_id) return []
    const rows = await r(Modules.FULFILLMENT).listShippingOptions(
      { shipping_profile_id },
      {
        ...ALL,
        relations: ["type", "rules", "service_zone", "service_zone.geo_zones"],
      }
    )
    return rows.map((o: any) => ({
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
    }))
  }

  return {
    async findLink(link_id) {
      const [l] = await r(SUPPLIER_CATALOGUE_MODULE).listSupplierProductLinks(
        { id: link_id },
        { take: 1, select: ["id", "product_id"] }
      )
      return l ? { product_id: l.product_id ?? null } : null
    },
    async load(link_id) {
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
      const product = row ? productOf(row) : null
      const validation = r(
        PRODUCT_VALIDATION_MODULE
      ) as ProductValidationModuleService
      const [
        supplier,
        score,
        open_match_ids,
        pending_cost_alert_ids,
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
        shippingOptions((row as any)?.shipping_profile?.id),
        validation.latestCostInputs(link_id),
        validation.latestAttestations(link_id),
      ])
      return {
        now,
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
        product,
        translations: translations.map((t: any) => ({
          reference_id: t.reference_id,
          locale_code: t.locale_code,
          translations: t.translations ?? null,
        })),
        regions: regions.map((x: any) => ({
          id: x.id,
          currency_code: String(x.currency_code).toLowerCase(),
          countries: (x.countries ?? []).map((c: any) => c.iso_2),
        })),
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

export function containerValidationDeps(
  container: MedusaContainer
): ValidationDeps {
  return {
    source: containerValidationSource(container),
    store: container.resolve<ProductValidationModuleService>(
      PRODUCT_VALIDATION_MODULE
    ),
    lifecycle: containerLifecycle(container),
    lock: medusaLock(container),
    checkImages: createImageChecker(),
  }
}
