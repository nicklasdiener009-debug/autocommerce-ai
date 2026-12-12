import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { CatalogueState, ExistingProduct } from "./plan"
import { externalKey, translationKey } from "./plan"
import type { ValidatedFeed } from "./validate"
import { BASE_LOCALE } from "./schema"
import { STORE_LAUNCH_MODULE } from "../../store-launch/setup"

/**
 * Loads fresh Medusa state for a validated feed (catalogue-import.md section
 * 6.3). Always called right before planning, also on apply, so a stale
 * preview can never be applied.
 */

export type ImportTargets = {
  sales_channel_id: string
  shipping_profile_id: string
  stock_location_id: string
}

export const DEFAULT_TARGETS = {
  salesChannel: "AutoCommerce Demo",
  shippingProfile: "Demo shipping profile",
  stockLocation: "Demo warehouse (virtual)",
}

export class ImportSetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ImportSetupError"
  }
}

/** The configured import channel belongs to a store profile (S-03): imports never publish into a store. */
export class ImportTargetStoreChannelError extends Error {
  readonly code = "import_target_is_store_channel"
  constructor() {
    super(
      "the configured import sales channel belongs to a store; imports never link or publish into a store channel"
    )
    this.name = "ImportTargetStoreChannelError"
  }
}

/** Throws when the channel is a store's channel. Read-only use of store_launch. */
export async function assertNotStoreChannel(
  container: MedusaContainer,
  salesChannelId: string
): Promise<void> {
  const stores = container.resolve(STORE_LAUNCH_MODULE) as {
    findStoreByChannel(id: string): Promise<unknown | null>
  }
  if (await stores.findStoreByChannel(salesChannelId))
    throw new ImportTargetStoreChannelError()
}

/**
 * True when the product is linked to any store's channel (lead review of
 * S-03): an import must not add variants to, or change the status of, a
 * product a store sells; that goes through store publication.
 */
export async function isStoreLinkedProduct(
  container: MedusaContainer,
  productId: string
): Promise<boolean> {
  const stores = (await (
    container.resolve(STORE_LAUNCH_MODULE) as {
      listStores(): Promise<{ sales_channel_id: string }[]>
    }
  ).listStores()) as { sales_channel_id: string }[]
  if (!stores.length) return false
  const channels = new Set(stores.map((s) => s.sales_channel_id))
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "sales_channels.id"],
    filters: { id: productId },
  })
  return ((data[0] as any)?.sales_channels ?? []).some((c: any) =>
    channels.has(c?.id)
  )
}

export async function resolveTargets(
  container: MedusaContainer,
  env: NodeJS.ProcessEnv = process.env
): Promise<ImportTargets> {
  const salesChannelName =
    env.CATALOGUE_IMPORT_SALES_CHANNEL || DEFAULT_TARGETS.salesChannel
  const profileName =
    env.CATALOGUE_IMPORT_SHIPPING_PROFILE || DEFAULT_TARGETS.shippingProfile
  const locationName =
    env.CATALOGUE_IMPORT_STOCK_LOCATION || DEFAULT_TARGETS.stockLocation
  const [channel] = await container
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ name: salesChannelName })
  const [profile] = await container
    .resolve(Modules.FULFILLMENT)
    .listShippingProfiles({ name: profileName })
  const [location] = await container
    .resolve(Modules.STOCK_LOCATION)
    .listStockLocations({ name: locationName })
  const missing = [
    !channel && "sales channel",
    !profile && "shipping profile",
    !location && "stock location",
  ].filter(Boolean)
  if (missing.length) {
    throw new ImportSetupError(
      `import target missing: ${missing.join(", ")} (run the seed first or set CATALOGUE_IMPORT_* names)`
    )
  }
  await assertNotStoreChannel(container, channel.id)
  return {
    sales_channel_id: channel.id,
    shipping_profile_id: profile.id,
    stock_location_id: location.id,
  }
}

export async function loadState(
  container: MedusaContainer,
  feed: ValidatedFeed,
  targets: ImportTargets
): Promise<CatalogueState> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const inventory = container.resolve(Modules.INVENTORY)
  const translation = container.resolve(Modules.TRANSLATION) as any
  const sourceId = feed.source.id
  const products = feed.valid.map((v) => v.product)
  const keys = products.map((p) => externalKey(sourceId, p.external_id))
  const handles = feed.valid.map((v) => v.handle)
  const skus = products.flatMap((p) => p.variants.map((v) => v.sku))
  const titles = products.map((p) => p.content[BASE_LOCALE].title)
  const categories = products.map((p) => p.category).filter(Boolean) as string[]

  const state: CatalogueState = {
    owned: new Map(),
    handles: new Map(),
    skus: new Map(),
    titles: new Map(),
    categories: new Set(),
    translations: new Map(),
  }
  if (!products.length) return state

  const { data: owned } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "external_id",
      "handle",
      "title",
      "subtitle",
      "description",
      "status",
      "thumbnail",
      "metadata",
      "images.url",
      "images.rank",
      "categories.handle",
      "options.id",
      "options.title",
      "options.values.id",
      "options.values.value",
      "variants.id",
      "variants.sku",
      "variants.title",
      "variants.metadata",
      "variants.options.value",
      "variants.options.option_id",
      "variants.price_set.prices.id",
      "variants.price_set.prices.amount",
      "variants.price_set.prices.currency_code",
      "variants.price_set.prices.rules_count",
      "variants.inventory_items.inventory_item_id",
    ],
    filters: { external_id: keys },
  })

  const itemIds = owned.flatMap((p: any) =>
    (p.variants ?? []).flatMap((v: any) =>
      (v.inventory_items ?? []).map((i: any) => i.inventory_item_id)
    )
  )
  const levels = itemIds.length
    ? await inventory.listInventoryLevels(
        { inventory_item_id: itemIds, location_id: targets.stock_location_id },
        { take: null }
      )
    : []
  const stockByItem = new Map(
    levels.map((l) => [l.inventory_item_id, Number(l.stocked_quantity)])
  )

  const prefix = `${sourceId}:`
  for (const p of owned as any[]) {
    if (typeof p.external_id !== "string" || !p.external_id.startsWith(prefix))
      continue
    const optionTitle = new Map<string, string>(
      (p.options ?? []).map((o: any) => [o.id, o.title])
    )
    const ep: ExistingProduct = {
      id: p.id,
      external_id: p.external_id,
      handle: p.handle,
      title: p.title,
      subtitle: p.subtitle ?? null,
      description: p.description ?? null,
      status: p.status,
      thumbnail: p.thumbnail ?? null,
      images: [...(p.images ?? [])]
        .sort((a: any, b: any) => (a.rank ?? 0) - (b.rank ?? 0))
        .map((i: any) => i.url),
      category_handles: (p.categories ?? []).map((c: any) => c.handle),
      options: (p.options ?? []).map((o: any) => ({
        id: o.id,
        title: o.title,
        values: (o.values ?? []).map((v: any) => ({
          id: v.id,
          value: v.value,
        })),
      })),
      metadata: p.metadata ?? {},
      variants: (p.variants ?? []).map((v: any) => {
        const item = v.inventory_items?.[0]?.inventory_item_id ?? null
        return {
          id: v.id,
          sku: v.sku ?? null,
          title: v.title,
          external_id:
            typeof v.metadata?.ac_external_id === "string"
              ? v.metadata.ac_external_id
              : null,
          metadata: v.metadata ?? {},
          options: Object.fromEntries(
            (v.options ?? []).map((o: any) => [
              optionTitle.get(o.option_id),
              o.value,
            ])
          ),
          prices: (v.price_set?.prices ?? []).map((pr: any) => ({
            id: pr.id,
            currency_code: pr.currency_code,
            amount: Number(pr.amount),
            has_rules: Number(pr.rules_count ?? 0) > 0,
          })),
          inventory_item_id: item,
          stocked_quantity:
            item && stockByItem.has(item) ? stockByItem.get(item)! : null,
        }
      }),
    }
    state.owned.set(p.external_id.slice(prefix.length), ep)
  }

  const { data: byHandle } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "external_id"],
    filters: { handle: handles },
  })
  for (const p of byHandle as any[])
    state.handles.set(p.handle, {
      id: p.id,
      external_id: p.external_id ?? null,
    })

  const { data: bySku } = await query.graph({
    entity: "product_variant",
    fields: ["id", "sku", "product_id"],
    filters: { sku: skus },
  })
  for (const v of bySku as any[])
    state.skus.set(v.sku, { variant_id: v.id, product_id: v.product_id })

  const ownedIds = new Set([...state.owned.values()].map((p) => p.id))
  const { data: byTitle } = await query.graph({
    entity: "product",
    fields: ["id", "title"],
    filters: { title: titles },
  })
  for (const p of byTitle as any[])
    if (!ownedIds.has(p.id)) state.titles.set(p.title, p.id)

  if (categories.length) {
    const { data: cats } = await query.graph({
      entity: "product_category",
      fields: ["id", "handle"],
      filters: { handle: categories },
    })
    for (const c of cats as any[]) state.categories.add(c.handle)
  }

  const refIds = [...state.owned.values()].flatMap((p) => [
    p.id,
    ...p.variants.map((v) => v.id),
    ...p.options.flatMap((o) => [o.id, ...o.values.map((v) => v.id)]),
  ])
  if (refIds.length) {
    const rows = await translation.listTranslations(
      { reference_id: refIds },
      { take: null }
    )
    for (const t of rows) {
      state.translations.set(
        translationKey(t.reference, t.reference_id, t.locale_code),
        {
          id: t.id,
          translations: t.translations ?? {},
        }
      )
    }
  }
  return state
}
