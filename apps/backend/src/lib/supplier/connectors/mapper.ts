import {
  EXTERNAL_RECORD_ID,
  type Attribute,
  type CanonicalProduct,
  type CanonicalVariant,
  type CostObservation,
  type FieldGroup,
  type FieldProvenance,
  type Locale,
  type MapContext,
  type MapResult,
  type MappingConfig,
  type Money,
  type QuarantineCode,
  type RawRecord,
  type RecordMapper,
  type StockObservation,
  type StockState,
} from "../contract"
import { CSV_ROWS_KEY } from "./csv-feed"
import { getPath, isPlainObject } from "./paths"

/**
 * Generic RecordMapper driven by MappingConfig (supplier-pipeline.md section
 * 5): it moves supplier fields into the canonical shape. The candidate it
 * builds is RAW: amounts are the supplier's text, text is not normalised,
 * GTINs and attribute names are unchecked. A RAW candidate never leaves the
 * mapper (contract v1.2, review AG8-30): it is handed to `MapperHooks`
 * (normalise + validate, see normalising-hooks.ts), and a mapper without the
 * hook for a domain returns a quarantine with code `pipeline_not_wired`.
 *
 * The mapper itself only quarantines what it cannot structurally map:
 * a missing or malformed external ID, a non-scalar where a scalar is
 * expected, a non-integer quantity, more than 100 variants.
 */

/** Marks a RAW candidate; the orchestrator rejects any record that still carries it. */
export const RAW_WARNING = "raw_unnormalised"
/** Quarantine code for a mapper whose normalisation hook is missing (contract v1.2). */
export const PIPELINE_NOT_WIRED = "pipeline_not_wired" satisfies QuarantineCode
export const MAX_VARIANTS = 100
const LOCALES: Locale[] = ["de-DE", "nl-NL"]
const STOCK_STATES: StockState[] = [
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
]
const MAX_RAW_TEXT = 20_000

/**
 * Normalise-and-validate step per domain. Receives the RAW candidate (money
 * as supplier text in `amount_minor`) and returns the final MapResult.
 */
export type MapperHooks = {
  product?: (
    p: CanonicalProduct,
    ctx: MapContext
  ) => MapResult<CanonicalProduct>
  stock?: (s: StockObservation, ctx: MapContext) => MapResult<StockObservation>
  cost?: (c: CostObservation, ctx: MapContext) => MapResult<CostObservation>
}

class Quarantine extends Error {
  constructor(
    readonly code: QuarantineCode,
    readonly path: string,
    message: string
  ) {
    super(message)
  }
}

/** A scalar as raw text; undefined when absent or empty. */
function scalar(
  data: unknown,
  path: string | undefined,
  field: string
): string | undefined {
  if (!path) return undefined
  const v = getPath(data, path)
  if (v === undefined || v === null) return undefined
  let s: string
  if (typeof v === "string") s = v
  else if (typeof v === "number" && Number.isFinite(v)) s = String(v)
  else if (typeof v === "boolean" || typeof v === "bigint") s = String(v)
  else
    throw new Quarantine(
      "schema_invalid",
      path,
      `${field} must be a single value`
    )
  if (s.length > MAX_RAW_TEXT)
    throw new Quarantine("too_long", path, `${field} is too long`)
  return s.trim() === "" ? undefined : s
}

function identifier(
  data: unknown,
  path: string | undefined,
  field: string,
  fallback?: string
): string {
  const v = scalar(data, path, field)?.trim() ?? fallback
  if (v === undefined)
    throw new Quarantine(
      "missing_required",
      path ?? field,
      `${field} is missing`
    )
  if (!EXTERNAL_RECORD_ID.test(v))
    throw new Quarantine(
      "invalid_identifier",
      path ?? field,
      `${field} is malformed`
    )
  return v
}

function integer(
  data: unknown,
  path: string | undefined,
  field: string,
  code: QuarantineCode
): number | undefined {
  const v = scalar(data, path, field)?.trim()
  if (v === undefined) return undefined
  if (!/^\d{1,9}$/.test(v))
    throw new Quarantine(
      code,
      path as string,
      `${field} must be a whole number`
    )
  return Number(v)
}

function stockState(
  word: string | undefined,
  mapping: MappingConfig,
  warnings: string[],
  quantity?: number
): StockState {
  // Without a state word a quantity decides (supplier-pipeline.md 6.4,
  // normalise/stock.ts): a quantity-only feed was "unknown" (B148-02).
  if (word === undefined || word.trim() === "")
    return quantity === undefined
      ? "unknown"
      : quantity > 0
        ? "in_stock"
        : "out_of_stock"
  const map = mapping.stock_states ?? {}
  const t = word.trim()
  if (Object.prototype.hasOwnProperty.call(map, t)) return map[t]
  const lower = t.toLowerCase()
  for (const [k, v] of Object.entries(map))
    if (k.toLowerCase() === lower) return v
  if ((STOCK_STATES as string[]).includes(lower)) return lower as StockState
  warnings.push("unmapped_stock_state")
  return "unknown"
}

/** Money in RAW form: `amount_minor` holds the supplier's amount text until normalised. */
function money(
  data: unknown,
  amountPath: string | undefined,
  currencyPath: string | undefined,
  field: string,
  ctx: MapContext
): Money | undefined {
  const amount = scalar(data, amountPath, field)
  if (amount === undefined) return undefined
  let currency = scalar(data, currencyPath, `${field}_currency`)?.trim()
  if (currency === undefined && ctx.supplier.currencies.length === 1)
    currency = ctx.supplier.currencies[0]
  if (currency === undefined) {
    throw new Quarantine(
      "missing_required",
      currencyPath ?? `${field}_currency`,
      `${field} currency is missing`
    )
  }
  return { currency, amount_minor: amount }
}

function attributes(
  data: unknown,
  f: Record<string, string>,
  mapping: MappingConfig
): Attribute[] {
  const out: Attribute[] = []
  // RAW: the supplier's attribute name; the normaliser maps it through
  // MappingConfig.attribute_keys to the fixed vocabulary.
  void mapping
  const push = (name: string, value: string, path: string) => {
    if (value.length > 1000)
      throw new Quarantine("too_long", path, "attribute is too long")
    out.push({ key: name, value, original: value })
  }
  if (f.attributes) {
    const node = getPath(data, f.attributes)
    if (isPlainObject(node)) {
      for (const [name, v] of Object.entries(node)) {
        const s = scalar(node, name, "attribute")
        if (s !== undefined) push(name, s, `${f.attributes}.${name}`)
        void v
      }
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => {
        const name = scalar(item, "name", "attribute name")
        const value = scalar(item, "value", "attribute value")
        if (name !== undefined && value !== undefined)
          push(name, value, `${f.attributes}.${i}`)
      })
    } else if (node !== undefined && node !== null && node !== "") {
      throw new Quarantine(
        "schema_invalid",
        f.attributes,
        "attributes must be an object or a list"
      )
    }
  }
  for (const [k, path] of Object.entries(f)) {
    if (!k.startsWith("attr.")) continue
    const s = scalar(data, path, k)
    if (s !== undefined) push(k.slice(5), s, path)
  }
  if (out.length > 200)
    throw new Quarantine(
      "schema_invalid",
      f.attributes ?? "attr",
      "too many attributes"
    )
  return out
}

function images(data: unknown, f: Record<string, string>): string[] {
  if (!f.images) return []
  const node = getPath(data, f.images)
  let list: string[]
  if (Array.isArray(node)) {
    list = node
      .map((_, i) => scalar(node, String(i), "image"))
      .filter((s): s is string => s !== undefined)
  } else {
    const s = scalar(data, f.images, "images")
    list = s === undefined ? [] : s.split(f["@list_separator"] ?? "|")
  }
  list = list.map((s) => s.trim()).filter((s) => s !== "")
  if (list.length > 20)
    throw new Quarantine("schema_invalid", f.images, "too many images")
  return list
}

function content(
  data: unknown,
  f: Record<string, string>,
  mapping: MappingConfig
) {
  const out: CanonicalProduct["content"] = {}
  const base: Locale = mapping.content_locale ?? "de-DE"
  for (const loc of LOCALES) {
    const pick = (field: "title" | "subtitle" | "description") =>
      f[`${field}.${loc}`] ?? (loc === base ? f[field] : undefined)
    const title = scalar(data, pick("title"), `title.${loc}`)
    const subtitle = scalar(data, pick("subtitle"), `subtitle.${loc}`)
    const description = scalar(data, pick("description"), `description.${loc}`)
    if (title === undefined) {
      if (subtitle !== undefined || description !== undefined) {
        throw new Quarantine(
          "missing_required",
          pick("title") ?? `title.${loc}`,
          `title (${loc}) is missing`
        )
      }
      continue
    }
    out[loc] = {
      title,
      ...(subtitle !== undefined ? { subtitle } : {}),
      ...(description !== undefined ? { description } : {}),
    }
  }
  return out
}

function variantSources(
  data: Record<string, unknown>,
  f: Record<string, string>
): unknown[] {
  if (f["@variants"]) {
    const node = getPath(data, f["@variants"])
    if (node === undefined || node === null) return [data]
    if (!Array.isArray(node))
      throw new Quarantine(
        "schema_invalid",
        f["@variants"],
        "variants must be a list"
      )
    return node
  }
  const rows = Object.prototype.hasOwnProperty.call(data, CSV_ROWS_KEY)
    ? data[CSV_ROWS_KEY]
    : undefined
  return Array.isArray(rows) ? rows : [data]
}

function variant(
  src: unknown,
  productId: string,
  single: boolean,
  ctx: MapContext,
  warnings: string[]
): CanonicalVariant {
  if (!isPlainObject(src))
    throw new Quarantine(
      "schema_invalid",
      "variants",
      "variant must be an object"
    )
  const f = ctx.supplier.mapping.fields
  const titles: Partial<Record<Locale, string>> = {}
  for (const loc of LOCALES) {
    const path =
      f[`variant_title.${loc}`] ??
      (loc === (ctx.supplier.mapping.content_locale ?? "de-DE")
        ? f.variant_title
        : undefined)
    const t = scalar(src, path, `variant_title.${loc}`)
    if (t !== undefined) titles[loc] = t
  }
  const options: Record<string, string> = {}
  for (const [k, path] of Object.entries(f)) {
    if (!k.startsWith("option.")) continue
    const v = scalar(src, path, k)
    if (v !== undefined) options[k.slice(7)] = v
  }
  const sku = scalar(src, f.sku, "sku")?.trim()
  const gtin = scalar(src, f.gtin, "gtin")?.trim()
  const mpn = scalar(src, f.mpn, "mpn")?.trim()
  const cost = money(src, f.cost, f.cost_currency, "cost", ctx)
  const rrp = money(src, f.rrp, f.rrp_currency, "rrp", ctx)
  const quantity = integer(src, f.quantity, "quantity", "invalid_quantity")
  return {
    // A single-variant record without a variant ID uses the product ID.
    external_variant_id: identifier(
      src,
      f.external_variant_id,
      "external_variant_id",
      single ? productId : undefined
    ),
    ...(sku !== undefined ? { sku } : {}),
    ...(gtin !== undefined ? { gtin } : {}),
    ...(mpn !== undefined ? { mpn } : {}),
    ...(Object.keys(titles).length ? { title: titles } : {}),
    ...(Object.keys(options).length ? { options } : {}),
    attributes: [],
    ...(cost ? { cost } : {}),
    ...(rrp ? { rrp } : {}),
    stock_state: stockState(
      scalar(src, f.stock_state, "stock_state"),
      ctx.supplier.mapping,
      warnings,
      quantity
    ),
    ...(quantity !== undefined ? { quantity } : {}),
  }
}

function provenance(
  ctx: MapContext,
  externalId: string,
  sourceUpdatedAt: string | undefined,
  groups: [FieldGroup, string | undefined][]
): Partial<Record<FieldGroup, FieldProvenance>> {
  const out: Partial<Record<FieldGroup, FieldProvenance>> = {}
  for (const [group, path] of groups) {
    if (!path) continue
    out[group] = {
      supplier_id: ctx.supplier.id,
      external_record_id: externalId,
      source_path: path,
      run_id: ctx.run_id,
      observed_at: ctx.observed_at,
      ...(sourceUpdatedAt ? { source_updated_at: sourceUpdatedAt } : {}),
      status: "valid",
    }
  }
  return out
}

function quarantined(
  raw: RawRecord,
  ctx: MapContext,
  e: unknown,
  externalId?: string
): MapResult<never> {
  if (!(e instanceof Quarantine)) throw e
  return {
    ok: false,
    quarantine: {
      supplier_id: ctx.supplier.id,
      ...(externalId ? { external_record_id: externalId } : {}),
      position: raw.position,
      errors: [
        { code: e.code, path: e.path.slice(0, 200), message: e.message },
      ],
    },
  }
}

/** Best-effort ID for quarantine reports (only if it matches the ID pattern). */
function safeId(data: unknown, path: string | undefined): string | undefined {
  if (!path) return undefined
  const v = getPath(data, path)
  return typeof v === "string" && EXTERNAL_RECORD_ID.test(v.trim())
    ? v.trim()
    : undefined
}

function notWired(
  raw: RawRecord,
  ctx: MapContext,
  domain: string,
  externalId?: string
): MapResult<never> {
  return {
    ok: false,
    quarantine: {
      supplier_id: ctx.supplier.id,
      ...(externalId ? { external_record_id: externalId } : {}),
      position: raw.position,
      errors: [
        {
          code: PIPELINE_NOT_WIRED,
          path: domain,
          message: `no normalisation hook for ${domain}`,
        },
      ],
    },
  }
}

/** Runs the hook and keeps the mapper's own warnings on success. */
function finish<T>(
  hook: ((v: T, ctx: MapContext) => MapResult<T>) | undefined,
  value: T,
  warnings: string[],
  raw: RawRecord,
  ctx: MapContext,
  domain: string,
  externalId: string
): MapResult<T> {
  if (!hook) return notWired(raw, ctx, domain, externalId)
  const r = hook(value, ctx)
  if (!r.ok) {
    return {
      ok: false,
      quarantine: {
        ...r.quarantine,
        position: r.quarantine.position ?? raw.position,
      },
    }
  }
  if (r.warnings.includes(RAW_WARNING)) {
    return notWired(raw, ctx, domain, externalId)
  }
  return { ok: true, value: r.value, warnings: [...warnings, ...r.warnings] }
}

export function createRecordMapper(hooks: MapperHooks = {}): RecordMapper {
  return {
    product(raw, ctx) {
      const f = ctx.supplier.mapping.fields
      const warnings: string[] = []
      try {
        const id = identifier(
          raw.data,
          f.external_product_id,
          "external_product_id"
        )
        const sources = variantSources(raw.data, f)
        if (sources.length > MAX_VARIANTS) {
          throw new Quarantine(
            "schema_invalid",
            f["@variants"] ?? "variants",
            `more than ${MAX_VARIANTS} variants`
          )
        }
        const single = sources.length === 1
        const variants = sources.map((s) =>
          variant(s, id, single, ctx, warnings)
        )
        const sourceUpdatedAt = scalar(
          raw.data,
          f.source_updated_at,
          "source_updated_at"
        )?.trim()
        const sourceSequence = scalar(
          raw.data,
          f.source_sequence,
          "source_sequence"
        )?.trim()
        const brand = scalar(raw.data, f.brand, "brand")
        const manufacturer = scalar(raw.data, f.manufacturer, "manufacturer")
        const category = scalar(raw.data, f.category_ref, "category_ref")
        const weight = integer(
          raw.data,
          f.weight_g,
          "weight_g",
          "schema_invalid"
        )
        const lead = integer(
          raw.data,
          f.lead_time_days,
          "lead_time_days",
          "schema_invalid"
        )
        const origin = scalar(
          raw.data,
          f.origin_country,
          "origin_country"
        )?.trim()
        const shipping = {
          ...(weight !== undefined ? { weight_g: weight } : {}),
          ...(lead !== undefined ? { lead_time_days: lead } : {}),
          ...(origin !== undefined ? { origin_country: origin } : {}),
        }
        const product: CanonicalProduct = {
          supplier_id: ctx.supplier.id,
          external_product_id: id,
          ...(brand !== undefined ? { brand } : {}),
          ...(manufacturer !== undefined ? { manufacturer } : {}),
          ...(category !== undefined ? { category_ref: category } : {}),
          content: content(raw.data, f, ctx.supplier.mapping),
          attributes: attributes(raw.data, f, ctx.supplier.mapping),
          images: images(raw.data, f),
          ...(Object.keys(shipping).length ? { shipping } : {}),
          variants,
          ...(sourceUpdatedAt ? { source_updated_at: sourceUpdatedAt } : {}),
          ...(sourceSequence ? { source_sequence: sourceSequence } : {}),
          observed_at: ctx.observed_at,
          run_id: ctx.run_id,
          provenance: provenance(ctx, id, sourceUpdatedAt, [
            ["identity", f.external_product_id],
            ["content", f["title.de-DE"] ?? f.title ?? f["title.nl-NL"]],
            [
              "attributes",
              f.attributes ??
                Object.entries(f).find(([k]) => k.startsWith("attr."))?.[1],
            ],
            ["images", f.images],
            ["category", f.category_ref],
            ["cost", f.cost],
            ["rrp", f.rrp],
            ["stock", f.stock_state ?? f.quantity],
            ["shipping", f.weight_g ?? f.lead_time_days ?? f.origin_country],
          ]),
        }
        return finish(hooks.product, product, warnings, raw, ctx, "product", id)
      } catch (e) {
        return quarantined(raw, ctx, e, safeId(raw.data, f.external_product_id))
      }
    },

    stock(raw, ctx) {
      const f = ctx.supplier.mapping.fields
      const warnings: string[] = []
      try {
        const external_variant_id = identifier(
          raw.data,
          f.external_variant_id ?? f.external_product_id,
          "external_variant_id"
        )
        const q = integer(raw.data, f.quantity, "quantity", "invalid_quantity")
        const obs: StockObservation = {
          supplier_id: ctx.supplier.id,
          external_variant_id,
          stock_state: stockState(
            scalar(raw.data, f.stock_state, "stock_state"),
            ctx.supplier.mapping,
            warnings,
            q
          ),
          observed_at: ctx.observed_at,
          run_id: ctx.run_id,
        }
        if (q !== undefined) obs.quantity = q
        const u = scalar(
          raw.data,
          f.source_updated_at,
          "source_updated_at"
        )?.trim()
        if (u) obs.source_updated_at = u
        const s = scalar(raw.data, f.source_sequence, "source_sequence")?.trim()
        if (s) obs.source_sequence = s
        return finish(
          hooks.stock,
          obs,
          warnings,
          raw,
          ctx,
          "stock",
          obs.external_variant_id
        )
      } catch (e) {
        return quarantined(
          raw,
          ctx,
          e,
          safeId(raw.data, f.external_variant_id ?? f.external_product_id)
        )
      }
    },

    cost(raw, ctx) {
      const f = ctx.supplier.mapping.fields
      try {
        const id = identifier(
          raw.data,
          f.external_variant_id ?? f.external_product_id,
          "external_variant_id"
        )
        const cost = money(raw.data, f.cost, f.cost_currency, "cost", ctx)
        if (!cost)
          throw new Quarantine(
            "missing_required",
            f.cost ?? "cost",
            "cost is missing"
          )
        const rrp = money(raw.data, f.rrp, f.rrp_currency, "rrp", ctx)
        const obs: CostObservation = {
          supplier_id: ctx.supplier.id,
          external_variant_id: id,
          cost,
          ...(rrp ? { rrp } : {}),
          cost_includes_vat: ctx.supplier.mapping.cost_includes_vat,
          observed_at: ctx.observed_at,
          run_id: ctx.run_id,
        }
        const u = scalar(
          raw.data,
          f.source_updated_at,
          "source_updated_at"
        )?.trim()
        if (u) obs.source_updated_at = u
        const s = scalar(raw.data, f.source_sequence, "source_sequence")?.trim()
        if (s) obs.source_sequence = s
        return finish(hooks.cost, obs, [], raw, ctx, "cost", id)
      } catch (e) {
        return quarantined(
          raw,
          ctx,
          e,
          safeId(raw.data, f.external_variant_id ?? f.external_product_id)
        )
      }
    },
  }
}
