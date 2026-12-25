import type { ExecArgs, MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  ProductStatus,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createInventoryLevelsWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import { StoreSetup } from "../modules/store-launch/setup"
import {
  SHIPPING_TYPE_CODE,
  shippingOptionPrices,
} from "../lib/markets/shipping"
import { DEMO_PRODUCTS, type DemoProduct } from "./demo-catalogue"
import { seedSyntheticResearchHistory } from "./seed-demo-research"
import {
  seedSyntheticSupplier,
  syntheticSupplierEnabled,
} from "./seed-demo-supplier"

/**
 * Idempotent demo seed (first-shopping-journey.md section 3, market-and-
 * checkout-rules.md section 3). TEST CONFIGURATION ONLY: synthetic products,
 * EUR 0.00 demo shipping, standard VAT rates labelled as test configuration.
 *
 * Re-running creates nothing new: every object is matched first (product
 * `handle`, region `name`, sales channel `name`, API key `title`, stock
 * location `name`, fulfilment set `name`, shipping option `name` per zone,
 * tax region `country_code`, translation `reference_id` + `locale_code`).
 *
 * Run: pnpm --filter @autocommerce/backend seed:demo
 * Rehearsals: SEED_SYNTHETIC_SUPPLIER=1 adds a synthetic supplier with routable
 * offers (seed-demo-supplier.ts, test only, ignored in production).
 */

/** Synthetic GPSR data (example.test): demo products pass the cart gate (B170-04b). */
const DEMO_SAFETY = {
  manufacturer: {
    name: "Demo Maker BV",
    address: "1 Teststraat, 3511 AA Utrecht",
    contact: "safety@maker.example.test",
    country: "NL",
  },
  warnings: {
    "de-DE": "Nur Demo-Ware.",
    "nl-NL": "Alleen demo-product.",
  },
}

export const SALES_CHANNEL_NAME = "AutoCommerce Demo"
export const API_KEY_TITLE = "AutoCommerce Demo storefront"
export const STOCK_LOCATION_NAME = "Demo warehouse (virtual)"
export const FULFILLMENT_SET_NAME = "Demo shipping NL+DE (test only)"
export const SHIPPING_OPTION_NAME = "Standard shipping"
export const LEGACY_SHIPPING_OPTION_NAME = "Demo shipping (test only)"
export const SHIPPING_PROFILE_NAME = "Demo shipping profile"
export const STRIPE_PROVIDER = "pp_stripe-checkout_stripe-checkout"
export const LOCALES = ["nl-NL", "de-DE"] as const

export const MARKETS = [
  { region: "Nederland", country: "nl", vat: 21, zone: "Nederland (test)" },
  { region: "Deutschland", country: "de", vat: 19, zone: "Deutschland (test)" },
] as const

/**
 * Second demo store (PROMPT-007 multi-store, AG-015-22): its own sales
 * channel, publishable key, `store_profile` and override price list, made by
 * `StoreSetup` (the same code path as POST /admin/ac/stores). It sells only
 * `STORE2_HANDLES` (so its catalogue differs from the first store) at the
 * first store's price minus 10 % (`STORE2_DISCOUNT_PERCENT`), in whole cents.
 * Never above it: the first store is the demo channel, not a store profile,
 * and checkout start refuses a non-store channel that sells below any store
 * (409 `below_store_price`, reason `undercuts_store`, owner rule P7). A
 * higher store 2 price made every store 2 product unsellable in the first
 * store (B185-10, G10).
 * Publication stays off and `restart_required` stays true: run the seed
 * before the API server and worker start, as the staging stack does.
 */
export const STORE2_NAME = "AutoCommerce Demo DE"
export const STORE2_STOREFRONT_URL = "http://localhost:8001"
export const STORE2_HANDLES = [
  "demo-mug",
  "demo-t-shirt",
  "demo-tote-bag",
  "demo-notebook",
  "demo-water-bottle",
] as const
export const STORE2_DISCOUNT_PERCENT = 10

/**
 * Store 2 price in cents for a store 1 price in EUR (exact integer maths,
 * rounded down so it never exceeds the store 1 price).
 */
export const store2PriceMinor = (eur: number) =>
  Math.floor((Math.round(eur * 100) * (100 - STORE2_DISCOUNT_PERCENT)) / 100)

type Logger = { info(m: string): void; warn(m: string): void }

export type SeedResult = {
  sales_channel_id: string
  publishable_key: string
  region_ids: Record<string, string>
  stock_location_id: string
  product_handles: string[]
  /** Only when `seedDemo(container, { secondStore: true })`. */
  store2?: {
    store_id: string
    sales_channel_id: string
    publishable_key: string
    product_handles: string[]
  }
  created: Record<string, number>
}

export async function seedDemo(
  container: MedusaContainer,
  options: { secondStore?: boolean; syntheticSupplier?: boolean } = {}
): Promise<SeedResult> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const storeModule = container.resolve(Modules.STORE)
  const salesChannelModule = container.resolve(Modules.SALES_CHANNEL)
  const regionModule = container.resolve(Modules.REGION)
  const taxModule = container.resolve(Modules.TAX)
  const apiKeyModule = container.resolve(Modules.API_KEY)
  const stockLocationModule = container.resolve(Modules.STOCK_LOCATION)
  const productModule = container.resolve(Modules.PRODUCT)
  const translationModule = container.resolve(Modules.TRANSLATION)
  const created: Record<string, number> = {}
  const count = (k: string) => (created[k] = (created[k] ?? 0) + 1)

  // 1. Sales channel
  let [channel] = await salesChannelModule.listSalesChannels({
    name: SALES_CHANNEL_NAME,
  })
  if (!channel) {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: SALES_CHANNEL_NAME,
            description: "Demo store (test only, no real orders)",
          },
        ],
      },
    })
    channel = result[0]
    count("sales_channel")
  }

  // 2. Store: EUR (tax inclusive), default channel, locales nl-NL and de-DE
  const [store] = await storeModule.listStores(
    {},
    { relations: ["supported_currencies", "supported_locales"] }
  )
  const hasEur = store.supported_currencies?.some(
    (c) => c.currency_code === "eur"
  )
  const localeCodes = new Set(
    (store as any).supported_locales?.map((l: any) => l.locale_code) ?? []
  )
  const missingLocale = LOCALES.some((l) => !localeCodes.has(l))
  if (
    !hasEur ||
    missingLocale ||
    store.default_sales_channel_id !== channel.id
  ) {
    await updateStoresWorkflow(container).run({
      input: {
        selector: { id: store.id },
        update: {
          supported_currencies: [
            { currency_code: "eur", is_default: true, is_tax_inclusive: true },
          ],
          supported_locales: LOCALES.map((locale_code) => ({ locale_code })),
          default_sales_channel_id: channel.id,
        },
      },
    })
    count("store_update")
  }

  // 3. Regions (one country each, EUR, Stripe Checkout, prices include VAT)
  const regionIds: Record<string, string> = {}
  for (const m of MARKETS) {
    const [existing] = await regionModule.listRegions({ name: m.region })
    if (existing) {
      regionIds[m.country] = existing.id
      continue
    }
    const { result } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: m.region,
            currency_code: "eur",
            countries: [m.country],
            payment_providers: [STRIPE_PROVIDER],
            automatic_taxes: true,
            is_tax_inclusive: true,
            metadata: { demo: true, test_configuration: true },
          },
        ],
      },
    })
    regionIds[m.country] = result[0].id
    count("region")
  }
  if (!store.default_region_id) {
    await updateStoresWorkflow(container).run({
      input: {
        selector: { id: store.id },
        update: { default_region_id: regionIds.nl },
      },
    })
  }

  // 4. Tax regions: standard VAT, labelled TEST CONFIGURATION (D-021)
  for (const m of MARKETS) {
    const regions = await taxModule.listTaxRegions({ country_code: m.country })
    if (regions.some((r) => !r.parent_id)) {
      continue
    }
    await createTaxRegionsWorkflow(container).run({
      input: [
        {
          country_code: m.country,
          provider_id: "tp_system",
          default_tax_rate: {
            rate: m.vat,
            code: `${m.country.toUpperCase()}-VAT-TEST`,
            name: `TEST CONFIGURATION: ${m.country.toUpperCase()} standard VAT ${m.vat}%`,
          },
        },
      ],
    })
    count("tax_region")
  }

  // 5. Publishable API key linked to the sales channel
  let [apiKey] = await apiKeyModule.listApiKeys({
    title: API_KEY_TITLE,
    type: "publishable",
  })
  if (!apiKey) {
    const { result } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          { title: API_KEY_TITLE, type: "publishable", created_by: "" },
        ],
      },
    })
    apiKey = result[0]
    count("api_key")
  }
  const { data: keyChannels } = await query.graph({
    entity: "api_key",
    fields: ["id", "sales_channels.id"],
    filters: { id: apiKey.id },
  })
  if (
    !keyChannels[0]?.sales_channels?.some((sc: any) => sc?.id === channel.id)
  ) {
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: { id: apiKey.id, add: [channel.id] },
    })
    count("api_key_link")
  }

  // 6. Stock location, fulfilment provider and sales channel links
  let [location] = await stockLocationModule.listStockLocations({
    name: STOCK_LOCATION_NAME,
  })
  if (!location) {
    const { result } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: STOCK_LOCATION_NAME,
            address: {
              address_1: "Virtual (test only)",
              city: "Amsterdam",
              country_code: "nl",
            },
          },
        ],
      },
    })
    location = result[0]
    count("stock_location")
  }
  const { data: locationLinks } = await query.graph({
    entity: "stock_location",
    fields: [
      "id",
      "sales_channels.id",
      "fulfillment_providers.id",
      "fulfillment_sets.id",
      "fulfillment_sets.name",
    ],
    filters: { id: location.id },
  })
  const loc = locationLinks[0] as any
  if (
    !loc?.fulfillment_providers?.some((p: any) => p?.id === "manual_manual")
  ) {
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
      [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
    })
    count("fulfillment_provider_link")
  }
  if (!loc?.sales_channels?.some((sc: any) => sc?.id === channel.id)) {
    await linkSalesChannelsToStockLocationWorkflow(container).run({
      input: { id: location.id, add: [channel.id] },
    })
    count("stock_location_channel_link")
  }

  // 7. Shipping profile, fulfilment set with NL and DE zones, D-045 rates
  let [profile] = await fulfillment.listShippingProfiles({
    name: SHIPPING_PROFILE_NAME,
  })
  if (!profile) {
    const { result } = await createShippingProfilesWorkflow(container).run({
      input: { data: [{ name: SHIPPING_PROFILE_NAME, type: "default" }] },
    })
    profile = result[0]
    count("shipping_profile")
  }
  let [fset] = await fulfillment.listFulfillmentSets(
    { name: FULFILLMENT_SET_NAME },
    { relations: ["service_zones", "service_zones.geo_zones"] }
  )
  if (!fset) {
    fset = await fulfillment.createFulfillmentSets({
      name: FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: MARKETS.map((m) => ({
        name: m.zone,
        geo_zones: [{ country_code: m.country, type: "country" as const }],
      })),
    })
    fset = (
      await fulfillment.listFulfillmentSets(
        { id: fset.id },
        { relations: ["service_zones", "service_zones.geo_zones"] }
      )
    )[0]
    count("fulfillment_set")
  }
  if (!loc?.fulfillment_sets?.some((fs: any) => fs?.id === fset.id)) {
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
      [Modules.FULFILLMENT]: { fulfillment_set_id: fset.id },
    })
    count("fulfillment_set_link")
  }
  for (const m of MARKETS) {
    const zone = fset.service_zones.find((z) => z.name === m.zone)
    if (!zone) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `service zone ${m.zone} missing from ${FULFILLMENT_SET_NAME}`
      )
    }
    const [option] = await fulfillment.listShippingOptions({
      name: SHIPPING_OPTION_NAME,
      service_zone: { id: zone.id },
    })
    if (option) {
      continue
    }
    const [legacy] = await fulfillment.listShippingOptions({
      name: LEGACY_SHIPPING_OPTION_NAME,
      service_zone: { id: zone.id },
    })
    if (legacy) {
      // An older seed made a EUR 0.00 demo option; the cheapest option wins at
      // checkout, so it would hide the real rate. Do not seed over it.
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `zone ${m.zone} still has the legacy "${LEGACY_SHIPPING_OPTION_NAME}" option (EUR 0.00); delete it or reset the database (db:reset), then seed again`
      )
    }
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: SHIPPING_OPTION_NAME,
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: zone.id,
          shipping_profile_id: profile.id,
          type: {
            label: SHIPPING_OPTION_NAME,
            description: "Carrier-neutral, no delivery promise (D-045)",
            code: SHIPPING_TYPE_CODE,
          },
          prices: shippingOptionPrices(m.country, regionIds[m.country]),
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    count("shipping_option")
  }

  // 8. Products (matched on handle), inventory levels for new variants
  const handles = DEMO_PRODUCTS.map((p) => p.handle)
  const existingProducts = await productModule.listProducts(
    { handle: handles },
    { select: ["id", "handle"] }
  )
  const existingHandles = new Set(existingProducts.map((p) => p.handle))
  const toCreate = DEMO_PRODUCTS.filter((p) => !existingHandles.has(p.handle))
  if (toCreate.length) {
    const { result: products } = await createProductsWorkflow(container).run({
      input: {
        products: toCreate.map((p) => ({
          title: p.de.title,
          subtitle: p.de.subtitle,
          description: p.de.description,
          handle: p.handle,
          status:
            p.status === "draft"
              ? ProductStatus.DRAFT
              : ProductStatus.PUBLISHED,
          metadata: { demo: true, ac_safety: DEMO_SAFETY },
          thumbnail: p.image,
          images: [{ url: p.image }],
          shipping_profile_id: profile.id,
          sales_channels: [{ id: channel.id }],
          options: p.options.map((o) => ({
            title: o.de,
            values: o.values.map((v) => v.de),
          })),
          variants: p.variants.map((v) => ({
            title: v.title.de,
            sku: v.sku,
            manage_inventory: true,
            allow_backorder: false,
            options: Object.fromEntries(
              v.options.map((value, i) => [
                p.options[i].de,
                p.options[i].values.find((x) => x.key === value)!.de,
              ])
            ),
            prices: [{ currency_code: "eur", amount: v.price }],
          })),
        })),
      },
    })
    count("products_batch")
    created.products = products.length

    const skus = toCreate.flatMap((p) => p.variants.map((v) => v.sku))
    const { data: variants } = await query.graph({
      entity: "product_variant",
      fields: ["id", "sku", "inventory_items.inventory_item_id"],
      filters: { sku: skus },
    })
    const stockBySku = new Map(
      toCreate.flatMap((p) => p.variants.map((v) => [v.sku, v.stock]))
    )
    const levels = variants.flatMap((v: any) =>
      (v.inventory_items ?? []).map((ii: any) => ({
        location_id: location.id,
        inventory_item_id: ii.inventory_item_id,
        stocked_quantity: stockBySku.get(v.sku) ?? 0,
      }))
    )
    if (levels.length) {
      await createInventoryLevelsWorkflow(container).run({
        input: { inventory_levels: levels },
      })
    }
  }

  // 9a. Second store: own channel, key, store profile, products, prices
  // Off by default: the integration tests build their own extra stores.
  const store2 = options.secondStore
    ? await seedSecondStore(container, location.id, count)
    : undefined

  // 9b. Synthetic supplier offers (test-only flag, B185-11)
  if (options.syntheticSupplier) {
    await seedSyntheticSupplier(container, count)
    await seedSyntheticResearchHistory(container, count)
  }

  // 9. Translations (Translation Module, exact locale codes nl-NL and de-DE)
  await seedTranslations(container, translationModule, query, logger)

  const result: SeedResult = {
    sales_channel_id: channel.id,
    publishable_key: apiKey.token,
    region_ids: regionIds,
    stock_location_id: location.id,
    product_handles: handles,
    store2,
    created,
  }
  return result
}

async function seedSecondStore(
  container: MedusaContainer,
  stockLocationId: string,
  count: (k: string) => number
): Promise<NonNullable<SeedResult["store2"]>> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const apiKeyModule = container.resolve(Modules.API_KEY)
  const setup = new StoreSetup(container)

  const { store, created } = await setup.createStore({
    name: STORE2_NAME,
    market: "de",
    locales: ["de-DE"],
    storefront_url: STORE2_STOREFRONT_URL,
    stock_location_id: stockLocationId,
  })
  if (created) count("store2")

  // Products: link the ones that are missing from this store's channel.
  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "sales_channels.id",
      "variants.id",
      "variants.sku",
    ],
    filters: { handle: [...STORE2_HANDLES] },
  })
  const missing = (products as any[]).filter(
    (p) => !p.sales_channels?.some((c: any) => c?.id === store.sales_channel_id)
  )
  if (missing.length) {
    await linkProductsToSalesChannelWorkflow(container).run({
      input: { id: store.sales_channel_id, add: missing.map((p) => p.id) },
    })
    created_n(count, "store2_product_link", missing.length)
  }

  // Prices: written once through StoreSetup (it upserts, so a re-run only
  // updates rows that already exist; count only what is new).
  const price = new Map(
    DEMO_PRODUCTS.flatMap((p) => p.variants.map((v) => [v.sku, v.price]))
  )
  const rows = (products as any[]).flatMap((p) =>
    (p.variants ?? []).map((v: any) => ({
      variant_id: v.id,
      amount: store2PriceMinor(price.get(v.sku) ?? 0),
      currency: "eur",
    }))
  )
  if (rows.length) {
    const r = await setup.setStorePrices(store.id, rows)
    created_n(count, "store2_price", r.created)
  }

  const [key] = await apiKeyModule.listApiKeys({
    id: [store.publishable_key_id],
  })
  return {
    store_id: store.id,
    sales_channel_id: store.sales_channel_id,
    publishable_key: key.token,
    product_handles: (products as any[]).map((p) => p.handle),
  }
}

const created_n = (count: (k: string) => number, k: string, n: number) => {
  for (let i = 0; i < n; i++) count(k)
}

async function seedTranslations(
  container: MedusaContainer,
  translationModule: any,
  query: any,
  logger: Logger
) {
  void container
  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "options.id",
      "options.title",
      "options.values.id",
      "options.values.value",
      "variants.id",
      "variants.sku",
    ],
    filters: { handle: DEMO_PRODUCTS.map((p) => p.handle) },
  })
  const wanted: {
    reference: string
    reference_id: string
    locale_code: string
    translations: Record<string, string>
  }[] = []
  for (const product of products) {
    const def = DEMO_PRODUCTS.find(
      (p) => p.handle === product.handle
    ) as DemoProduct
    for (const locale of LOCALES) {
      const lang = locale === "nl-NL" ? "nl" : "de"
      wanted.push({
        reference: "product",
        reference_id: product.id,
        locale_code: locale,
        translations: def[lang],
      })
      for (const variant of product.variants ?? []) {
        const vDef = def.variants.find((v) => v.sku === variant.sku)
        if (vDef) {
          wanted.push({
            reference: "product_variant",
            reference_id: variant.id,
            locale_code: locale,
            translations: { title: vDef.title[lang] },
          })
        }
      }
      for (const option of product.options ?? []) {
        const oDef = def.options.find((o) => o.de === option.title)
        if (!oDef) {
          continue
        }
        wanted.push({
          reference: "product_option",
          reference_id: option.id,
          locale_code: locale,
          translations: { title: oDef[lang] },
        })
        for (const value of option.values ?? []) {
          const valDef = oDef.values.find((x) => x.de === value.value)
          if (valDef) {
            wanted.push({
              reference: "product_option_value",
              reference_id: value.id,
              locale_code: locale,
              translations: { value: valDef[lang] },
            })
          }
        }
      }
    }
  }
  if (!wanted.length) {
    return
  }
  const existing = await translationModule.listTranslations(
    { reference_id: [...new Set(wanted.map((w) => w.reference_id))] },
    { take: null }
  )
  const have = new Set(
    existing.map((t: any) => `${t.reference_id}|${t.locale_code}`)
  )
  const missing = wanted.filter(
    (w) => !have.has(`${w.reference_id}|${w.locale_code}`)
  )
  if (missing.length) {
    await translationModule.createTranslations(missing)
    logger.info(`[seed-demo] translations created: ${missing.length}`)
  }
}

export default async function seedDemoScript({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  logger.info("[seed-demo] seeding demo store (TEST CONFIGURATION ONLY)")
  // The demo script seeds both stores; SEED_SECOND_STORE=0 seeds only one.
  const result = await seedDemo(container, {
    secondStore: process.env.SEED_SECOND_STORE !== "0",
    syntheticSupplier: syntheticSupplierEnabled(),
  })
  logger.info(
    `[seed-demo] done: sales_channel=${result.sales_channel_id} regions=${Object.values(result.region_ids).join(",")} created=${JSON.stringify(result.created)}`
  )
  // The publishable key is public by design (sent by every storefront request).
  logger.info(`[seed-demo] publishable_key=${result.publishable_key}`)
  if (result.store2) {
    logger.info(
      `[seed-demo] store2_publishable_key=${result.store2.publishable_key}`
    )
  }
}
