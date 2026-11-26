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
  linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import { DEMO_PRODUCTS, type DemoProduct } from "./demo-catalogue"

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
 */

export const SALES_CHANNEL_NAME = "AutoCommerce Demo"
export const API_KEY_TITLE = "AutoCommerce Demo storefront"
export const STOCK_LOCATION_NAME = "Demo warehouse (virtual)"
export const FULFILLMENT_SET_NAME = "Demo shipping NL+DE (test only)"
export const SHIPPING_OPTION_NAME = "Demo shipping (test only)"
export const SHIPPING_PROFILE_NAME = "Demo shipping profile"
export const STRIPE_PROVIDER = "pp_stripe-checkout_stripe-checkout"
export const LOCALES = ["nl-NL", "de-DE"] as const

export const MARKETS = [
  { region: "Nederland", country: "nl", vat: 21, zone: "Nederland (test)" },
  { region: "Deutschland", country: "de", vat: 19, zone: "Deutschland (test)" },
] as const

type Logger = { info(m: string): void; warn(m: string): void }

export type SeedResult = {
  sales_channel_id: string
  publishable_key: string
  region_ids: Record<string, string>
  stock_location_id: string
  product_handles: string[]
  created: Record<string, number>
}

export async function seedDemo(
  container: MedusaContainer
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

  // 7. Shipping profile, fulfilment set with NL and DE zones, EUR 0.00 options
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
            description: "Test only: no delivery promise, nothing is shipped",
            code: "demo-test",
          },
          prices: [
            { currency_code: "eur", amount: 0 },
            { region_id: regionIds[m.country], amount: 0 },
          ],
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
          metadata: { demo: true },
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

  // 9. Translations (Translation Module, exact locale codes nl-NL and de-DE)
  await seedTranslations(container, translationModule, query, logger)

  const result: SeedResult = {
    sales_channel_id: channel.id,
    publishable_key: apiKey.token,
    region_ids: regionIds,
    stock_location_id: location.id,
    product_handles: handles,
    created,
  }
  return result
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
  const result = await seedDemo(container)
  logger.info(
    `[seed-demo] done: sales_channel=${result.sales_channel_id} regions=${Object.values(result.region_ids).join(",")} created=${JSON.stringify(result.created)}`
  )
  // The publishable key is public by design (sent by every storefront request).
  logger.info(`[seed-demo] publishable_key=${result.publishable_key}`)
}
