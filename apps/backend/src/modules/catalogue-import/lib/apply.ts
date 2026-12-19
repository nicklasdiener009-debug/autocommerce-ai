import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createProductVariantsWorkflow,
  linkProductsToSalesChannelWorkflow,
  updateInventoryLevelsWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import type { ExistingProduct, PlanRecord } from "./plan"
import { externalKey, productTranslations, translationKey } from "./plan"
import {
  BASE_LOCALE,
  LOCALES,
  type FeedProduct,
  type FeedVariant,
} from "./schema"
import { assertNotStoreChannel, type ImportTargets } from "./state"

/**
 * Apply step (catalogue-import.md section 6.6): standard Medusa workflows per
 * product. Stock and translations are synchronised idempotently after the
 * product workflow, so re-running a file repairs a partially applied product.
 */

/**
 * Image rows with alt text (AG-007-22 content gate): the supplier feed has no
 * alt text, so it is the product title, numbered after the first image.
 */
export function imagesWithAlt(urls: string[], title: string) {
  return urls.map((url, i) => ({
    url,
    metadata: { alt: i === 0 ? title : `${title} (${i + 1})` },
  }))
}

export type ApplyContext = {
  container: MedusaContainer
  sourceId: string
  targets: ImportTargets
  /** category handle -> id */
  categoryIds: Map<string, string>
  /** Supplier profile (section 10): absent images, category, prices and stock are not managed. */
  supplier?: boolean
  /**
   * Image mirror (B169-01): maps supplier image URLs to our own copies;
   * failed ones are dropped. When absent the URLs are used as they are
   * (tests, demo seed).
   */
  mirror?: (urls: string[]) => Promise<string[]>
}

import { imagesSource, resolveUpdateImages } from "./update-images"

async function productImages(ctx: ApplyContext, urls: string[]) {
  return ctx.mirror ? ctx.mirror(urls) : urls
}

/** The EUR selling price a feed variant sets; none in the supplier profile without a price. */
const eurPrices = (v: FeedVariant) =>
  v.prices.length
    ? [{ currency_code: "eur", amount: Number(v.prices[0].amount) }]
    : []
const variantMetadata = (
  v: FeedVariant,
  existing: Record<string, unknown> = {}
) => ({
  ...existing,
  ac_external_id: v.external_id,
})

export async function ensureCategories(
  container: MedusaContainer,
  handles: string[]
): Promise<{ ids: Map<string, string>; created: number }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const wanted = [...new Set(handles)]
  const ids = new Map<string, string>()
  if (!wanted.length) return { ids, created: 0 }
  const load = async () => {
    const { data } = await query.graph({
      entity: "product_category",
      fields: ["id", "handle"],
      filters: { handle: wanted },
    })
    for (const c of data as any[]) ids.set(c.handle, c.id)
  }
  await load()
  const missing = wanted.filter((h) => !ids.has(h))
  if (missing.length) {
    await createProductCategoriesWorkflow(container).run({
      input: {
        product_categories: missing.map((handle) => ({
          name: handle,
          handle,
          is_active: true,
          is_internal: false,
        })),
      },
    })
    await load()
  }
  return { ids, created: missing.length }
}

export async function applyCreate(
  ctx: ApplyContext,
  p: FeedProduct,
  rec: PlanRecord
): Promise<string> {
  const base = p.content[BASE_LOCALE]
  const images = await productImages(ctx, p.images)
  // fingerprint of the feed URLs this mirror attempt was made for, also when
  // some failed: an unchanged feed is not fetched again on every run
  const createSrc = ctx.mirror ? imagesSource(p.images) : undefined
  const { result } = await createProductsWorkflow(ctx.container).run({
    input: {
      products: [
        {
          title: base.title,
          subtitle: base.subtitle,
          description: base.description,
          handle: rec.handle!,
          external_id: externalKey(ctx.sourceId, p.external_id),
          // Always draft first; published only as the last step (AG7-02).
          status: ProductStatus.DRAFT,
          metadata: {
            ac_import: importMeta(
              ctx,
              p,
              rec.target_status === "published",
              createSrc
            ),
            ...(p.safety ? { ac_safety: p.safety } : {}),
          },
          thumbnail: images[0],
          images: imagesWithAlt(images, base.title),
          category_ids: p.category
            ? [ctx.categoryIds.get(p.category)!]
            : undefined,
          shipping_profile_id: ctx.targets.shipping_profile_id,
          // No sales channel link on a draft (AG-007-06, lifecycle 7.2): a
          // channel is linked only when the import itself publishes.
          options: p.options.map((o) => ({
            title: o.title[BASE_LOCALE],
            values: o.values.map((v) => v[BASE_LOCALE]),
          })),
          variants: p.variants.map((v) => ({
            title: v.title[BASE_LOCALE],
            sku: v.sku,
            manage_inventory: true,
            allow_backorder: false,
            metadata: variantMetadata(v),
            options: v.options,
            prices: eurPrices(v),
          })),
        },
      ],
    },
  })
  const productId = result[0].id
  await syncStock(ctx, productId, p)
  await syncTranslations(ctx, productId, p)
  if (rec.target_status === "published") {
    // Product metadata is replaced on update, so the publish write carries the
    // safety information the create wrote (IR-248 M1).
    await publishLast(
      ctx,
      productId,
      p,
      p.safety ? { ac_safety: p.safety } : {},
      createSrc
    )
  }
  return productId
}

const importMeta = (
  ctx: ApplyContext,
  p: FeedProduct,
  pendingPublish: boolean,
  imagesSrc?: string
) => ({
  source: ctx.sourceId,
  external_id: p.external_id,
  ...(pendingPublish ? { pending_publish: true } : {}),
  ...(imagesSrc ? { images_src: imagesSrc } : {}),
})

/**
 * Adds the import's configured sales channel to a product unless it is
 * already linked. Never removes or replaces other channels' links, so it
 * never goes through updateProductsWorkflow's `sales_channels`, which
 * replaces all links (AG-007-06).
 */
async function linkConfiguredChannel(ctx: ApplyContext, productId: string) {
  // Guard again at apply: nothing is linked into a store's channel.
  await assertNotStoreChannel(ctx.container, ctx.targets.sales_channel_id)
  const query = ctx.container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "sales_channels.id"],
    filters: { id: productId },
  })
  const linked = ((data[0] as any)?.sales_channels ?? []).some(
    (sc: any) => sc?.id === ctx.targets.sales_channel_id
  )
  if (linked) return
  await linkProductsToSalesChannelWorkflow(ctx.container).run({
    input: { id: ctx.targets.sales_channel_id, add: [productId] },
  })
}

/**
 * Publishes only after variants, prices, stock and translations were written,
 * so a failure earlier leaves the product draft (AG7-02). The configured
 * channel is linked right before the status change, so a failed link leaves
 * a pending draft that a re-run repairs.
 */
async function publishLast(
  ctx: ApplyContext,
  productId: string,
  p: FeedProduct,
  metadata: Record<string, unknown>,
  imagesSrc?: string
) {
  await linkConfiguredChannel(ctx, productId)
  await updateProductsWorkflow(ctx.container).run({
    input: {
      products: [
        {
          id: productId,
          status: ProductStatus.PUBLISHED,
          metadata: {
            ...metadata,
            ac_import: importMeta(ctx, p, false, imagesSrc),
          },
        },
      ],
    },
  })
}

export async function applyUpdate(
  ctx: ApplyContext,
  p: FeedProduct,
  existing: ExistingProduct,
  rec: PlanRecord
): Promise<void> {
  const fields = new Set(rec.changes.map((c) => c.field))
  const base = p.content[BASE_LOCALE]
  const publishAtEnd =
    rec.target_status === "published" && existing.status !== "published"
  // GPSR safety info (B162-04b) travels in product metadata; every metadata
  // write below starts from this merged value so none drops it.
  const metadata: Record<string, unknown> =
    fields.has("safety") && p.safety
      ? { ...existing.metadata, ac_safety: p.safety }
      : existing.metadata
  const prevSrc = (existing.metadata?.ac_import as any)?.images_src as
    string | undefined
  if (publishAtEnd) {
    // Mark the pending publish first, so a failed run can finish it as a repair.
    await updateProductsWorkflow(ctx.container).run({
      input: {
        products: [
          {
            id: existing.id,
            metadata: {
              ...metadata,
              ac_import: importMeta(ctx, p, true, prevSrc),
            },
          },
        ],
      },
    })
  } else if (fields.has("safety") && p.safety) {
    await updateProductsWorkflow(ctx.container).run({
      input: { products: [{ id: existing.id, metadata }] },
    })
  }

  // mirror only when the plan saw an image change; other updates leave images alone
  const upd = fields.has("images")
    ? await resolveUpdateImages(ctx, p.images)
    : { set: false, images: [] as string[], thumbnail: null }
  const newSrc = upd.set && ctx.mirror ? imagesSource(p.images) : prevSrc
  if (
    ["title", "subtitle", "description", "images", "category", "status"].some(
      (f) => fields.has(f)
    )
  ) {
    await updateProductsWorkflow(ctx.container).run({
      input: {
        products: [
          {
            id: existing.id,
            title: base.title,
            // Supplier profile: omitted subtitle/description stay as they are (AG8-34).
            ...(ctx.supplier && base.subtitle === undefined
              ? {}
              : { subtitle: base.subtitle ?? null }),
            ...(ctx.supplier && base.description === undefined
              ? {}
              : { description: base.description }),
            status:
              rec.target_status === "published" && !publishAtEnd
                ? ProductStatus.PUBLISHED
                : ProductStatus.DRAFT,
            ...(!upd.set
              ? {}
              : {
                  thumbnail: upd.thumbnail,
                  images: imagesWithAlt(upd.images, base.title),
                  metadata: {
                    ...metadata,
                    ac_import: importMeta(ctx, p, publishAtEnd, newSrc),
                  },
                }),
            ...(ctx.supplier && !p.category
              ? {}
              : {
                  category_ids: p.category
                    ? [ctx.categoryIds.get(p.category)!]
                    : [],
                }),
          },
        ],
      },
    })
  }

  // Existing variants: SKU, title, EUR price, external id in metadata.
  const updates: any[] = []
  const creates: any[] = []
  for (const fv of p.variants) {
    const ev =
      existing.variants.find((v) => v.external_id === fv.external_id) ??
      existing.variants.find((v) => !v.external_id && v.sku === fv.sku)
    if (!ev) {
      creates.push({
        product_id: existing.id,
        title: fv.title[BASE_LOCALE],
        sku: fv.sku,
        manage_inventory: true,
        allow_backorder: false,
        metadata: variantMetadata(fv),
        options: fv.options,
        prices: eurPrices(fv),
      })
      continue
    }
    const touched = rec.changes.some(
      (c) =>
        c.target === fv.external_id &&
        /^variant\.(sku|title|price\.eur|external_id)$/.test(c.field)
    )
    if (!touched) continue
    const eur = ev.prices.find(
      (pr) => pr.currency_code === "eur" && !pr.has_rules
    )
    updates.push({
      id: ev.id,
      sku: fv.sku,
      title: fv.title[BASE_LOCALE],
      metadata: variantMetadata(fv, ev.metadata),
      ...(fv.prices.length
        ? {
            prices: [
              {
                ...(eur ? { id: eur.id } : {}),
                currency_code: "eur",
                amount: Number(fv.prices[0].amount),
              },
            ],
          }
        : {}),
    })
  }
  if (updates.length) {
    await updateProductVariantsWorkflow(ctx.container).run({
      input: { product_variants: updates },
    })
  }
  if (creates.length) {
    await createProductVariantsWorkflow(ctx.container).run({
      input: { product_variants: creates },
    })
  }
  await syncStock(ctx, existing.id, p)
  await syncTranslations(ctx, existing.id, p)
  if (publishAtEnd) {
    await publishLast(ctx, existing.id, p, metadata, newSrc)
  }
}

/** Sets stocked quantity at the import's stock location for every feed variant. */
export async function syncStock(
  ctx: ApplyContext,
  productId: string,
  p: FeedProduct
) {
  const query = ctx.container.resolve(ContainerRegistrationKeys.QUERY)
  const inventory = ctx.container.resolve(Modules.INVENTORY)
  const { data } = await query.graph({
    entity: "product_variant",
    fields: ["id", "sku", "inventory_items.inventory_item_id"],
    filters: { product_id: productId },
  })
  const stockBySku = new Map(p.variants.map((v) => [v.sku, v.stock]))
  const items = (data as any[]).flatMap((v) =>
    stockBySku.has(v.sku)
      ? (v.inventory_items ?? []).map((i: any) => ({
          item: i.inventory_item_id as string,
          qty: stockBySku.get(v.sku) as number | undefined,
        }))
      : []
  )
  if (!items.length) return
  const levels = await inventory.listInventoryLevels(
    {
      inventory_item_id: items.map((i) => i.item),
      location_id: ctx.targets.stock_location_id,
    },
    { take: null }
  )
  const have = new Map(
    levels.map((l) => [l.inventory_item_id, Number(l.stocked_quantity)])
  )
  // A variant without feed stock (supplier profile) gets level 0 once and is
  // never updated here: stock belongs to the stock domain, never "unlimited".
  const create = items
    .filter((i) => !have.has(i.item))
    .map((i) => ({ item: i.item, qty: i.qty ?? 0 }))
  const update = items.filter(
    (i) => i.qty !== undefined && have.has(i.item) && have.get(i.item) !== i.qty
  )
  if (create.length) {
    await createInventoryLevelsWorkflow(ctx.container).run({
      input: {
        inventory_levels: create.map((i) => ({
          location_id: ctx.targets.stock_location_id,
          inventory_item_id: i.item,
          stocked_quantity: i.qty,
        })),
      },
    })
  }
  if (update.length) {
    await updateInventoryLevelsWorkflow(ctx.container).run({
      input: {
        updates: update.map((i) => ({
          location_id: ctx.targets.stock_location_id,
          inventory_item_id: i.item,
          stocked_quantity: i.qty,
        })),
      },
    })
  }
}

/** Creates missing and updates differing nl-NL/de-DE translations. Never deletes. */
export async function syncTranslations(
  ctx: ApplyContext,
  productId: string,
  p: FeedProduct
) {
  const query = ctx.container.resolve(ContainerRegistrationKeys.QUERY)
  const translation = ctx.container.resolve(Modules.TRANSLATION) as any
  const { data } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "options.id",
      "options.title",
      "options.values.id",
      "options.values.value",
      "variants.id",
      "variants.sku",
    ],
    filters: { id: productId },
  })
  const product = data[0] as any
  const wanted: {
    reference: string
    reference_id: string
    locale_code: string
    translations: Record<string, string>
  }[] = []
  for (const locale of LOCALES) {
    const pt = productTranslations(p, locale, !!ctx.supplier)
    if (pt)
      wanted.push({
        reference: "product",
        reference_id: productId,
        locale_code: locale,
        translations: pt,
      })
    for (const v of product.variants ?? []) {
      const fv = p.variants.find((x) => x.sku === v.sku)
      if (fv && fv.title[locale] !== undefined)
        wanted.push({
          reference: "product_variant",
          reference_id: v.id,
          locale_code: locale,
          translations: { title: fv.title[locale]! },
        })
    }
    for (const o of product.options ?? []) {
      const fo = p.options.find((x) => x.title[BASE_LOCALE] === o.title)
      if (!fo) continue
      if (fo.title[locale] !== undefined)
        wanted.push({
          reference: "product_option",
          reference_id: o.id,
          locale_code: locale,
          translations: { title: fo.title[locale]! },
        })
      for (const val of o.values ?? []) {
        const fv = fo.values.find((x) => x[BASE_LOCALE] === val.value)
        if (fv && fv[locale] !== undefined)
          wanted.push({
            reference: "product_option_value",
            reference_id: val.id,
            locale_code: locale,
            translations: { value: fv[locale]! },
          })
      }
    }
  }
  if (!wanted.length) return
  const existing = await translation.listTranslations(
    { reference_id: [...new Set(wanted.map((w) => w.reference_id))] },
    { take: null }
  )
  const have = new Map<string, any>(
    existing.map((t: any) => [
      translationKey(t.reference, t.reference_id, t.locale_code),
      t,
    ])
  )
  const create: typeof wanted = []
  const update: { id: string; translations: Record<string, unknown> }[] = []
  for (const w of wanted) {
    const t = have.get(
      translationKey(w.reference, w.reference_id, w.locale_code)
    )
    if (!t) {
      create.push(w)
      continue
    }
    const differs = Object.entries(w.translations).some(
      ([k, v]) => (t.translations?.[k] ?? "") !== v
    )
    if (differs)
      update.push({
        id: t.id,
        translations: { ...(t.translations ?? {}), ...w.translations },
      })
  }
  if (create.length) await translation.createTranslations(create)
  if (update.length) await translation.updateTranslations(update)
}
