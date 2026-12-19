import { imagesSource } from "./update-images"
import type { ValidProduct } from "./validate"
import { BASE_LOCALE, LOCALES, type Locale, type RecordError } from "./schema"

/**
 * JSON with sorted keys: Postgres jsonb returns keys in its own order, so a
 * stored metadata block never equals the feed's by plain JSON.stringify.
 */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : x
  )
}

/**
 * Plan step (catalogue-import.md section 6.4): compares each valid feed
 * product with fresh Medusa state and decides one action. Pure: the state is
 * loaded by state.ts, the plan is applied by apply.ts.
 */

export type Translation = { id: string; translations: Record<string, unknown> }

export type ExistingVariant = {
  id: string
  sku: string | null
  title: string
  external_id: string | null
  metadata: Record<string, unknown>
  /** German option title -> German value */
  options: Record<string, string>
  prices: {
    id: string
    currency_code: string
    amount: number
    has_rules: boolean
  }[]
  inventory_item_id: string | null
  /** Stocked quantity at the import's stock location; null without a level. */
  stocked_quantity: number | null
}

export type ExistingProduct = {
  id: string
  external_id: string
  handle: string
  title: string
  subtitle: string | null
  description: string | null
  status: "draft" | "published" | "proposed" | "rejected"
  thumbnail: string | null
  images: string[]
  category_handles: string[]
  options: {
    id: string
    title: string
    values: { id: string; value: string }[]
  }[]
  variants: ExistingVariant[]
  metadata: Record<string, unknown>
}

export type CatalogueState = {
  /** Products this source owns, by feed external id. */
  owned: Map<string, ExistingProduct>
  /** Every product by handle (any owner). */
  handles: Map<string, { id: string; external_id: string | null }>
  /** Every variant by SKU (any owner). */
  skus: Map<string, { variant_id: string; product_id: string }>
  /** Products not owned by this source, by German title (duplicate hint). */
  titles: Map<string, string>
  categories: Set<string>
  /** `${reference}|${reference_id}|${locale}` -> translation */
  translations: Map<string, Translation>
}

export type Action =
  "create" | "unchanged" | "update_minor" | "update" | "conflict" | "invalid"
export type Result =
  | "would_apply"
  | "needs_confirmation"
  | "blocked"
  | "no_change"
  | "applied"
  | "failed"

export type Change = {
  field: string
  /** German option values or variant external id for variant changes. */
  target?: string
  old?: unknown
  new?: unknown
  minor?: boolean
}

export type PlanRecord = {
  index: number
  external_id: string
  action: Action
  result: Result
  product_id?: string
  handle?: string
  /** Status that apply writes (draft unless publishing is allowed). */
  target_status?: "draft" | "published"
  changes: Change[]
  errors: RecordError[]
  warnings: { code: string; message: string }[]
}

export type PlanFlags = { confirm_updates: boolean; publish: boolean }

export const externalKey = (sourceId: string, externalId: string) =>
  `${sourceId}:${externalId}`
export const translationKey = (reference: string, id: string, locale: string) =>
  `${reference}|${id}|${locale}`

export const normAmount = (a: number | string) => Number(a).toFixed(2)
const norm = (s: string | null | undefined) => (s ?? "").trim()

/**
 * The translation rows an import wants for a product's own fields. In the
 * supplier profile only the fields the feed carries are managed (AG8-34):
 * an omitted subtitle or description is left out, never written as "".
 */
export function productTranslations(
  p: ValidProduct["product"],
  locale: Locale,
  supplier = false
): Record<string, string> | null {
  const c = p.content[locale]
  if (!c) return null
  if (!supplier)
    return {
      title: c.title,
      subtitle: c.subtitle ?? "",
      description: c.description ?? "",
    }
  const out: Record<string, string> = { title: c.title }
  if (c.subtitle !== undefined) out.subtitle = c.subtitle
  if (c.description !== undefined) out.description = c.description
  return out
}

function sameTranslation(
  have: Translation | undefined,
  want: Record<string, unknown>
) {
  if (!have) return false
  return Object.entries(want).every(
    ([k, v]) => norm(have.translations[k] as string) === norm(v as string)
  )
}

export type PlanOptions = {
  /** Supplier profile (section 10): absent images, category, prices and stock are not managed. */
  supplier?: boolean
}

/**
 * `publish_requires_price` (section 10): a product is published only when
 * every variant has an EUR selling price, from the feed or already in Medusa.
 */
function lacksSellingPrice(
  p: ValidProduct["product"],
  existing?: ExistingProduct
): boolean {
  return p.variants.some((fv) => {
    if (fv.prices.length) return false
    const ev = existing?.variants.find((v) => v.external_id === fv.external_id)
    return !ev?.prices.some((pr) => pr.currency_code === "eur" && !pr.has_rules)
  })
}

const PRICE_WARNING = {
  code: "publish_requires_price",
  message:
    "stays draft: every variant needs an EUR selling price set by an operator",
}

export function planProduct(
  sourceId: string,
  vp: ValidProduct,
  state: CatalogueState,
  flags: PlanFlags,
  opts: PlanOptions = {}
): PlanRecord {
  const p = vp.product
  const rec: PlanRecord = {
    index: vp.index,
    external_id: p.external_id,
    action: "unchanged",
    result: "no_change",
    handle: vp.handle,
    changes: [],
    errors: [],
    warnings: [],
  }
  const conflict = (code: string, message: string) => {
    rec.errors.push({ external_id: p.external_id, path: "", code, message })
  }
  const wantsPublish = p.status === "published"
  const existing = state.owned.get(p.external_id)

  if (!existing) {
    // ----- create
    rec.action = "create"
    const h = state.handles.get(vp.handle)
    if (h)
      conflict("handle_taken", `handle ${vp.handle} belongs to another product`)
    for (const v of p.variants) {
      if (state.skus.has(v.sku))
        conflict("sku_taken", `SKU ${v.sku} belongs to another product`)
    }
    if (rec.errors.length) return block(rec)
    const dup = state.titles.get(p.content[BASE_LOCALE].title)
    if (dup) {
      rec.warnings.push({
        code: "possible_duplicate",
        message: `an existing product (${dup}) has the same German title`,
      })
    }
    rec.target_status = wantsPublish && flags.publish ? "published" : "draft"
    if (rec.target_status === "published" && lacksSellingPrice(p)) {
      rec.target_status = "draft"
      rec.warnings.push(PRICE_WARNING)
    }
    if (wantsPublish && !flags.publish) {
      rec.warnings.push({
        code: "publish_skipped",
        message: "created as draft: publish flag not set",
      })
    }
    rec.changes.push({ field: "product", new: "created" })
    rec.result = "would_apply"
    return rec
  }

  // ----- existing product owned by this source
  rec.product_id = existing.id
  rec.handle = existing.handle
  if (p.handle && p.handle !== existing.handle) {
    rec.warnings.push({
      code: "handle_ignored",
      message: "handle is set on create only",
    })
  }
  const c = (change: Change) => rec.changes.push(change)
  const base = p.content[BASE_LOCALE]

  // Option structure must be unchanged (v1).
  const feedOptions = new Map(
    p.options.map((o) => [
      o.title[BASE_LOCALE],
      new Set(o.values.map((v) => v[BASE_LOCALE])),
    ])
  )
  const sameOptions =
    existing.options.length === feedOptions.size &&
    existing.options.every((o) => {
      const want = feedOptions.get(o.title)
      const have = new Set(o.values.map((v) => v.value))
      return (
        want && want.size === have.size && [...want].every((v) => have.has(v))
      )
    })
  if (!sameOptions) {
    conflict(
      "options_changed",
      "changing a product's options is not supported by import v1"
    )
    return block(rec)
  }

  if (norm(existing.title) !== norm(base.title))
    c({ field: "title", old: existing.title, new: base.title })
  // Supplier profile: an omitted subtitle or description is not managed (AG8-34).
  const subtitleManaged = !(opts.supplier && base.subtitle === undefined)
  const descriptionManaged = !(opts.supplier && base.description === undefined)
  if (subtitleManaged && norm(existing.subtitle) !== norm(base.subtitle))
    c({ field: "subtitle", old: existing.subtitle, new: base.subtitle ?? null })
  if (
    descriptionManaged &&
    norm(existing.description) !== norm(base.description)
  )
    c({ field: "description", new: "changed" })
  const imagesManaged = !(opts.supplier && p.images.length === 0)
  // A product whose images were mirrored holds our own copies: compare the
  // fingerprint of the feed URLs it was mirrored from (B169-11).
  const imagesSrc = (existing.metadata?.ac_import as any)?.images_src
  const imagesDiffer =
    typeof imagesSrc === "string"
      ? imagesSrc !== imagesSource(p.images)
      : existing.images.join("|") !== p.images.join("|") ||
        existing.thumbnail !== p.images[0]
  if (imagesManaged && imagesDiffer) {
    c({ field: "images", old: existing.images, new: p.images })
  }
  // GPSR safety info (B162-04b): managed only when the feed carries it.
  if (
    p.safety &&
    canonicalJson(existing.metadata?.ac_safety ?? null) !==
      canonicalJson(p.safety)
  )
    c({ field: "safety", new: "changed" })
  const wantCats = p.category ? [p.category] : []
  const categoryManaged = !(opts.supplier && !p.category)
  if (
    categoryManaged &&
    existing.category_handles.slice().sort().join("|") !== wantCats.join("|")
  ) {
    c({ field: "category", old: existing.category_handles, new: wantCats })
  }

  // Status: publishing needs the publish flag; unpublishing needs an explicit
  // `status: draft` and confirm_updates; a missing status keeps the current one.
  const haveStatus = existing.status === "published" ? "published" : "draft"
  const pendingPublish =
    (existing.metadata?.ac_import as any)?.pending_publish === true
  rec.target_status = haveStatus
  if (wantsPublish && haveStatus !== "published") {
    if (flags.publish && lacksSellingPrice(p, existing)) {
      rec.warnings.push(PRICE_WARNING)
    } else if (flags.publish) {
      rec.target_status = "published"
      // Finishing a publish this import started (a run that failed before its
      // last step) is a repair, not a new decision.
      c({
        field: "status",
        old: existing.status,
        new: "published",
        minor: pendingPublish,
      })
    } else {
      rec.warnings.push({
        code: "publish_skipped",
        message: "stays draft: publish flag not set",
      })
    }
  } else if (p.status === "draft" && haveStatus === "published") {
    rec.target_status = "draft"
    c({ field: "status", old: existing.status, new: "draft" })
  }

  // Product translations: a missing row is a minor repair, a different one significant.
  for (const locale of LOCALES) {
    const want = productTranslations(p, locale, !!opts.supplier)
    if (!want) continue
    const have = state.translations.get(
      translationKey("product", existing.id, locale)
    )
    if (!have)
      c({
        field: `translation.${locale}`,
        new: "missing, will be created",
        minor: true,
      })
    else if (!sameTranslation(have, want))
      c({ field: `translation.${locale}`, new: "changed" })
  }
  for (const o of existing.options) {
    const fo = p.options.find((x) => x.title[BASE_LOCALE] === o.title)!
    for (const locale of LOCALES) {
      const have = state.translations.get(
        translationKey("product_option", o.id, locale)
      )
      const want = { title: fo.title[locale] }
      if (want.title === undefined) {
        // Supplier profile: no Dutch label supplied, nothing to translate.
      } else if (!have)
        c({
          field: `option_translation.${locale}`,
          target: o.title,
          new: "missing, will be created",
          minor: true,
        })
      else if (!sameTranslation(have, want))
        c({
          field: `option_translation.${locale}`,
          target: o.title,
          old: have.translations.title,
          new: want.title,
        })
      for (const v of o.values) {
        const fv = fo.values.find((x) => x[BASE_LOCALE] === v.value)!
        const hv = state.translations.get(
          translationKey("product_option_value", v.id, locale)
        )
        const wv = { value: fv[locale] }
        if (wv.value === undefined) continue
        if (!hv)
          c({
            field: `option_value_translation.${locale}`,
            target: v.value,
            new: "missing, will be created",
            minor: true,
          })
        else if (!sameTranslation(hv, wv))
          c({
            field: `option_value_translation.${locale}`,
            target: v.value,
            old: hv.translations.value,
            new: wv.value,
          })
      }
    }
  }

  // Variants
  const matched = new Set<string>()
  for (const fv of p.variants) {
    const ev =
      existing.variants.find((v) => v.external_id === fv.external_id) ??
      existing.variants.find((v) => !v.external_id && v.sku === fv.sku)
    const target = fv.external_id
    if (!ev) {
      if (state.skus.has(fv.sku)) {
        conflict("sku_taken", `SKU ${fv.sku} belongs to another variant`)
        continue
      }
      c({ field: "variant", target, new: "created" })
      continue
    }
    matched.add(ev.id)
    const optionsDiffer = Object.entries(fv.options).some(
      ([t, v]) => ev.options[t] !== v
    )
    if (optionsDiffer) {
      conflict(
        "variant_options_changed",
        `variant ${target}: option values cannot change`
      )
      continue
    }
    if (ev.sku !== fv.sku) {
      const owner = state.skus.get(fv.sku)
      if (owner && owner.variant_id !== ev.id) {
        conflict("sku_taken", `SKU ${fv.sku} belongs to another variant`)
        continue
      }
      c({ field: "variant.sku", target, old: ev.sku, new: fv.sku })
    }
    if (ev.external_id !== fv.external_id)
      c({
        field: "variant.external_id",
        target,
        new: fv.external_id,
        minor: true,
      })
    if (norm(ev.title) !== norm(fv.title[BASE_LOCALE]))
      c({
        field: "variant.title",
        target,
        old: ev.title,
        new: fv.title[BASE_LOCALE],
      })
    const eur = ev.prices.find(
      (pr) => pr.currency_code === "eur" && !pr.has_rules
    )
    // No feed price (supplier profile): the selling price is not managed.
    const wantAmount = fv.prices.length ? normAmount(fv.prices[0].amount) : null
    if (
      wantAmount !== null &&
      (!eur || normAmount(eur.amount) !== wantAmount)
    ) {
      if (ev.prices.some((pr) => pr !== eur)) {
        // Prices in other currencies or with rules are protected (section 5).
        conflict(
          "protected_prices",
          `variant ${target}: has prices the import does not manage`
        )
        continue
      }
      c({
        field: "variant.price.eur",
        target,
        old: eur ? normAmount(eur.amount) : null,
        new: wantAmount,
      })
    }
    if (fv.stock !== undefined && ev.stocked_quantity !== fv.stock) {
      c({
        field: "variant.stock",
        target,
        old: ev.stocked_quantity,
        new: fv.stock,
        minor: true,
      })
    }
    for (const locale of LOCALES) {
      const have = state.translations.get(
        translationKey("product_variant", ev.id, locale)
      )
      const want = { title: fv.title[locale] }
      if (want.title === undefined) continue
      if (!have)
        c({
          field: `variant.translation.${locale}`,
          target,
          new: "missing, will be created",
          minor: true,
        })
      else if (!sameTranslation(have, want))
        c({
          field: `variant.translation.${locale}`,
          target,
          old: have.translations.title,
          new: want.title,
        })
    }
  }
  if (rec.errors.length) return block(rec)
  for (const ev of existing.variants) {
    if (!matched.has(ev.id)) {
      rec.warnings.push({
        code: "not_in_feed",
        message: `variant ${ev.sku ?? ev.id} is not in the feed and is kept`,
      })
    }
  }

  if (!rec.changes.length) return rec
  const significant = rec.changes.some((ch) => !ch.minor)
  rec.action = significant ? "update" : "update_minor"
  rec.result =
    significant && !flags.confirm_updates ? "needs_confirmation" : "would_apply"
  return rec
}

function block(rec: PlanRecord): PlanRecord {
  rec.action = "conflict"
  rec.result = "blocked"
  rec.changes = []
  return rec
}
