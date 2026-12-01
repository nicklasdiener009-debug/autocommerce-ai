import type {
  Attribute,
  CanonicalProduct,
  CanonicalVariant,
  CostObservation,
  FieldGroup,
  FieldProvenance,
  LocalisedContent,
  Locale,
  MapResult,
  QuarantineCode,
  QuarantinedRecord,
  StockObservation,
  StockState,
} from "../contract"
import { EXTERNAL_RECORD_ID } from "../contract"
import { normaliseAttributes } from "../normalise/attributes"
import { NormaliseError } from "../normalise/errors"
import { validateGtin } from "../normalise/gtin"
import { validateMoney } from "../normalise/money"
import { normaliseStock } from "../normalise/stock"
import { boundedOriginal, normaliseText, TEXT_LIMITS } from "../normalise/text"
import {
  BASE_LOCALE,
  costObservationSchema,
  LIMITS,
  LOCALES,
  productSchema,
  stockObservationSchema,
} from "./schema"

/**
 * Canonical validation (supplier-pipeline.md section 4): strict shape, then
 * the deterministic normalisers of section 6. A record either comes out
 * normalised (with warnings) or is quarantined with contract codes and
 * paths; nothing is repaired by guessing. Pure: no I/O.
 */

/** Catalogue SKU pattern (catalogue-import.md section 3). */
export const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const IMAGE_EXT = /\.(jpe?g|png|webp|avif)$/i

export type CanonicalRules = {
  supplier_id: string
  /** Supplier's declared currencies (EUR is always allowed). */
  currencies?: readonly string[]
  /** Lower-case https image hosts (CATALOGUE_IMAGE_HOSTS). */
  image_hosts: readonly string[]
  /** Supplier attribute names to canonical keys (MappingConfig.attribute_keys). */
  attribute_keys?: Record<string, string>
}

type Err = QuarantinedRecord["errors"][number]
const MAX_ERRORS = 20

class Collector {
  errors: Err[] = []
  warnings: string[] = []
  normalised = new Set<FieldGroup>()
  add(code: QuarantineCode, path: string, message: string) {
    if (this.errors.length < MAX_ERRORS)
      this.errors.push({ code, path, message })
  }
  /** Runs a normaliser; a NormaliseError becomes a record error. */
  run<T>(path: string, fn: () => T): T | undefined {
    try {
      return fn()
    } catch (e) {
      if (e instanceof NormaliseError) {
        this.add(e.code, path, e.message)
        return undefined
      }
      throw e
    }
  }
}

function zodCode(issue: { code: string; input?: unknown }): QuarantineCode {
  if (issue.code === "invalid_type" && issue.input === undefined)
    return "missing_required"
  if (issue.code === "too_big") return "too_long"
  return "schema_invalid"
}

function shapeErrors(
  c: Collector,
  issues: {
    code: string
    path: PropertyKey[]
    message: string
    input?: unknown
  }[]
) {
  for (const issue of issues)
    c.add(zodCode(issue), issue.path.map(String).join("."), issue.message)
}

/** The https-only image rules of catalogue-import.md section 3; null = allowed. */
export function imageProblem(
  url: string,
  hosts: readonly string[]
): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return "image must be an https URL"
  }
  if (u.protocol !== "https:") return "image URL must use https"
  if (u.username || u.password) return "image URL must not contain credentials"
  if (u.search || u.hash) return "image URL must not have a query or fragment"
  if (u.port) return "image URL must not set a port"
  if (!hosts.includes(u.hostname.toLowerCase()))
    return "image host is not in the allow-list"
  if (!IMAGE_EXT.test(u.pathname))
    return "image must be .jpg, .jpeg, .png, .webp or .avif"
  return null
}

function text(
  c: Collector,
  group: FieldGroup,
  path: string,
  value: string | undefined,
  max: number | undefined,
  multiline = false
): string | undefined {
  if (value === undefined) return undefined
  const r = c.run(path, () => normaliseText(value, { max, multiline }))
  if (!r) return undefined
  if (r.changed) c.normalised.add(group)
  for (const w of r.warnings) c.warnings.push(`${path}: ${w}`)
  return r.value
}

function attributes(
  c: Collector,
  group: FieldGroup,
  path: string,
  list: Attribute[],
  keys: Record<string, string> | undefined
): Attribute[] {
  const r = c.run(path, () =>
    normaliseAttributes(
      list.map((a) => ({
        name: a.key,
        value: a.value,
        unit: a.unit,
        original: a.original,
      })),
      keys,
      { canonical: true }
    )
  )
  if (!r) return []
  const before = JSON.stringify(list)
  if (JSON.stringify(r.attributes) !== before) c.normalised.add(group)
  for (const w of r.warnings) c.warnings.push(`${path}: ${w}`)
  return r.attributes
}

function identifier(c: Collector, path: string, value: string) {
  if (!EXTERNAL_RECORD_ID.test(value))
    c.add(
      "invalid_identifier",
      path,
      "external id does not match ^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$"
    )
}

function variant(
  c: Collector,
  v: CanonicalVariant,
  i: number,
  rules: CanonicalRules
): CanonicalVariant {
  const at = `variants.${i}`
  identifier(c, `${at}.external_variant_id`, v.external_variant_id)
  const out: CanonicalVariant = {
    external_variant_id: v.external_variant_id,
    attributes: attributes(
      c,
      "attributes",
      `${at}.attributes`,
      v.attributes,
      rules.attribute_keys
    ),
    stock_state: v.stock_state as StockState,
  }
  const raw: Record<string, string> = { ...(v.raw_identifiers ?? {}) }
  if (v.sku !== undefined) {
    const sku = v.sku.trim()
    if (!SKU.test(sku))
      c.add(
        "invalid_identifier",
        `${at}.sku`,
        "SKU does not match the catalogue SKU pattern"
      )
    else out.sku = sku
  }
  if (v.gtin !== undefined) {
    const g = validateGtin(v.gtin)
    if (g.ok) {
      out.gtin = g.gtin
      if (g.gtin !== v.gtin) c.normalised.add("identity")
    } else {
      // Invalid GTINs are kept for research and never matched on (section 4).
      raw.gtin = boundedOriginal(v.gtin).slice(0, 200)
      c.warnings.push(`${at}.gtin: gtin_invalid (${g.reason})`)
      c.normalised.add("identity")
    }
  }
  if (v.mpn !== undefined) {
    const mpn = text(c, "identity", `${at}.mpn`, v.mpn, 100)
    if (mpn) out.mpn = mpn
  }
  if (Object.keys(raw).length) out.raw_identifiers = raw
  if (v.title) {
    const title: Partial<Record<Locale, string>> = {}
    for (const l of LOCALES) {
      const t = text(
        c,
        "content",
        `${at}.title.${l}`,
        v.title[l],
        TEXT_LIMITS.option
      )
      if (t) title[l] = t
    }
    if (Object.keys(title).length) out.title = title
  }
  if (v.options) {
    const options: Record<string, string> = {}
    for (const [k, val] of Object.entries(v.options)) {
      const name = text(c, "content", `${at}.options`, k, TEXT_LIMITS.option)
      const value = text(
        c,
        "content",
        `${at}.options.${k}`,
        val,
        TEXT_LIMITS.option
      )
      if (!name || !value) {
        c.add(
          "missing_required",
          `${at}.options`,
          "option names and values must not be empty"
        )
        continue
      }
      if (options[name] !== undefined)
        c.add("schema_invalid", `${at}.options`, "option name appears twice")
      options[name] = value
    }
    if (Object.keys(options).length > LIMITS.options)
      c.add(
        "schema_invalid",
        `${at}.options`,
        `more than ${LIMITS.options} options`
      )
    if (Object.keys(options).length) out.options = options
  }
  const allowed = rules.currencies ?? []
  if (v.cost) {
    const m = c.run(`${at}.cost`, () => validateMoney(v.cost!, allowed))
    if (m) out.cost = m
  }
  if (v.rrp) {
    const m = c.run(`${at}.rrp`, () => validateMoney(v.rrp!, allowed))
    if (m) out.rrp = m
  }
  const st = c.run(`${at}.quantity`, () =>
    normaliseStock(v.stock_state, v.quantity)
  )
  if (st) {
    out.stock_state = st.stock_state
    if (st.quantity !== undefined) out.quantity = st.quantity
  }
  return out
}

function quarantined(
  supplierId: string,
  input: unknown,
  position: number | undefined,
  errors: Err[]
): { ok: false; quarantine: QuarantinedRecord } {
  const rec = input as {
    external_product_id?: unknown
    external_variant_id?: unknown
  }
  const ext =
    typeof rec?.external_product_id === "string"
      ? rec.external_product_id
      : typeof rec?.external_variant_id === "string"
        ? rec.external_variant_id
        : undefined
  return {
    ok: false,
    quarantine: {
      supplier_id: supplierId,
      ...(ext !== undefined && EXTERNAL_RECORD_ID.test(ext)
        ? { external_record_id: ext }
        : {}),
      ...(position !== undefined ? { position } : {}),
      errors,
    },
  }
}

export function validateProduct(
  input: unknown,
  rules: CanonicalRules,
  position?: number
): MapResult<CanonicalProduct> {
  const c = new Collector()
  const res = productSchema.safeParse(input, { reportInput: true })
  if (!res.success) {
    shapeErrors(c, res.error.issues as any)
    return quarantined(rules.supplier_id, input, position, c.errors)
  }
  const p = res.data as unknown as CanonicalProduct
  if (p.supplier_id !== rules.supplier_id)
    c.add("schema_invalid", "supplier_id", "record belongs to another supplier")
  identifier(c, "external_product_id", p.external_product_id)

  // Other locales are not mapped (contract section 4): dropped with a warning.
  for (const l of Object.keys(p.content))
    if (!(LOCALES as readonly string[]).includes(l))
      c.warnings.push(`content.${l}: locale_not_mapped`)
  const content: Partial<Record<Locale, LocalisedContent>> = {}
  for (const l of LOCALES) {
    const lc = p.content[l]
    if (!lc) continue
    const title = text(
      c,
      "content",
      `content.${l}.title`,
      lc.title,
      TEXT_LIMITS.title
    )
    if (!title) {
      if (l !== BASE_LOCALE)
        c.warnings.push(`content.${l}: dropped (empty title)`)
      continue
    }
    const out: LocalisedContent = { title }
    const sub = text(
      c,
      "content",
      `content.${l}.subtitle`,
      lc.subtitle,
      TEXT_LIMITS.subtitle
    )
    const desc = text(
      c,
      "content",
      `content.${l}.description`,
      lc.description,
      TEXT_LIMITS.description,
      true
    )
    if (sub) out.subtitle = sub
    if (desc) out.description = desc
    content[l] = out
  }
  if (!content[BASE_LOCALE])
    c.add(
      "missing_base_locale",
      "content.de-DE",
      "German base content with a title is required"
    )

  const out: CanonicalProduct = {
    supplier_id: p.supplier_id,
    external_product_id: p.external_product_id,
    content,
    attributes: attributes(
      c,
      "attributes",
      "attributes",
      p.attributes,
      rules.attribute_keys
    ),
    images: [],
    variants: [],
    observed_at: p.observed_at,
    run_id: p.run_id,
    provenance: {},
  }
  for (const f of ["brand", "manufacturer", "category_ref"] as const) {
    const v = text(
      c,
      f === "category_ref" ? "category" : "identity",
      f,
      p[f],
      undefined
    )
    // Brand feeds brand + MPN matching, so it is never cut (AG8-07).
    if (v && v.length > 120)
      c.add("too_long", f, `${f} is longer than 120 characters`)
    else if (v) out[f] = v
  }
  const seenImages = new Set<string>()
  p.images.forEach((url, i) => {
    const problem = imageProblem(url, rules.image_hosts)
    if (problem) c.add("image_not_allowed", `images.${i}`, problem)
    else if (!seenImages.has(url)) seenImages.add(url)
  })
  out.images = [...seenImages]
  if (out.images.length > LIMITS.images) {
    out.images = out.images.slice(0, LIMITS.images)
    c.warnings.push(
      `images: images_truncated (kept the first ${LIMITS.images})`
    )
    c.normalised.add("images")
  }
  if (p.shipping && Object.keys(p.shipping).length)
    out.shipping = { ...p.shipping }
  if (p.source_updated_at) out.source_updated_at = p.source_updated_at
  if (p.source_sequence) out.source_sequence = p.source_sequence

  out.variants = p.variants.map((v, i) => variant(c, v, i, rules))

  // Variant identity within one product (contract 7.1 rules 3 and 6).
  const ids = new Set<string>()
  const skus = new Set<string>()
  const combos = new Set<string>()
  const optionNames = JSON.stringify(
    Object.keys(out.variants[0]?.options ?? {}).sort()
  )
  out.variants.forEach((v, i) => {
    if (ids.has(v.external_variant_id))
      c.add(
        "duplicate_external_id",
        `variants.${i}.external_variant_id`,
        "variant external id appears twice in the product"
      )
    ids.add(v.external_variant_id)
    if (v.sku) {
      if (skus.has(v.sku))
        c.add(
          "duplicate_sku",
          `variants.${i}.sku`,
          "SKU appears twice in the product"
        )
      skus.add(v.sku)
    }
    const names = Object.keys(v.options ?? {}).sort()
    if (JSON.stringify(names) !== optionNames)
      c.add(
        "schema_invalid",
        `variants.${i}.options`,
        "all variants must name the same options"
      )
    else if (names.length) {
      const combo = names.map((n) => v.options![n]).join("\u0000")
      if (combos.has(combo))
        c.add(
          "schema_invalid",
          `variants.${i}.options`,
          "two variants have the same option values"
        )
      combos.add(combo)
    }
  })

  // Provenance: keep what the connector reported, mark groups changed here.
  for (const [g, prov] of Object.entries(p.provenance) as [
    FieldGroup,
    FieldProvenance,
  ][]) {
    if (prov.supplier_id !== p.supplier_id)
      c.add(
        "schema_invalid",
        `provenance.${g}.supplier_id`,
        "provenance names another supplier"
      )
    out.provenance[g] = {
      ...prov,
      status:
        c.normalised.has(g) && prov.status === "valid"
          ? "normalised"
          : prov.status,
    }
  }

  if (c.errors.length)
    return quarantined(rules.supplier_id, input, position, c.errors)
  return { ok: true, value: out, warnings: c.warnings }
}

function observationCommon(
  c: Collector,
  o: { supplier_id: string; external_variant_id: string },
  rules: CanonicalRules
) {
  if (o.supplier_id !== rules.supplier_id)
    c.add("schema_invalid", "supplier_id", "record belongs to another supplier")
  identifier(c, "external_variant_id", o.external_variant_id)
}

export function validateStockObservation(
  input: unknown,
  rules: CanonicalRules,
  position?: number
): MapResult<StockObservation> {
  const c = new Collector()
  const res = stockObservationSchema.safeParse(input, { reportInput: true })
  if (!res.success) {
    shapeErrors(c, res.error.issues as any)
    return quarantined(rules.supplier_id, input, position, c.errors)
  }
  const o = res.data as unknown as StockObservation
  observationCommon(c, o, rules)
  const st = c.run("quantity", () => normaliseStock(o.stock_state, o.quantity))
  if (c.errors.length || !st)
    return quarantined(rules.supplier_id, input, position, c.errors)
  const { quantity: _q, ...rest } = o
  return {
    ok: true,
    value: {
      ...rest,
      stock_state: st.stock_state,
      ...(st.quantity !== undefined ? { quantity: st.quantity } : {}),
    },
    warnings: st.warnings,
  }
}

export function validateCostObservation(
  input: unknown,
  rules: CanonicalRules,
  position?: number
): MapResult<CostObservation> {
  const c = new Collector()
  const res = costObservationSchema.safeParse(input, { reportInput: true })
  if (!res.success) {
    shapeErrors(c, res.error.issues as any)
    return quarantined(rules.supplier_id, input, position, c.errors)
  }
  const o = res.data as unknown as CostObservation
  observationCommon(c, o, rules)
  const allowed = rules.currencies ?? []
  const cost = c.run("cost", () => validateMoney(o.cost, allowed))
  const rrp = o.rrp
    ? c.run("rrp", () => validateMoney(o.rrp!, allowed))
    : undefined
  if (c.errors.length || !cost)
    return quarantined(rules.supplier_id, input, position, c.errors)
  const { rrp: _r, ...rest } = o
  return {
    ok: true,
    value: { ...rest, cost, ...(rrp ? { rrp } : {}) },
    warnings: [],
  }
}

export type ValidatedBatch = {
  valid: { position: number; product: CanonicalProduct; warnings: string[] }[]
  quarantine: QuarantinedRecord[]
}

/**
 * Validates a batch and applies the feed-wide identity rules of contract 7.1:
 * a repeated external product ID quarantines the later record (first wins,
 * by feed order); a SKU on variants of two different products quarantines
 * every product involved; a variant ID used by two products quarantines the
 * later one (offers are keyed by supplier and variant ID).
 */
export function validateProductBatch(
  inputs: unknown[],
  rules: CanonicalRules
): ValidatedBatch {
  const quarantine: QuarantinedRecord[] = []
  const valid: ValidatedBatch["valid"] = []
  const seenProducts = new Set<string>()
  const seenVariants = new Set<string>()
  inputs.forEach((input, i) => {
    const position = i + 1
    const r = validateProduct(input, rules, position)
    if (!r.ok) {
      quarantine.push(r.quarantine)
      // A quarantined record still reserves its IDs: first wins (AG8-05).
      const raw = input as {
        supplier_id?: unknown
        external_product_id?: unknown
        variants?: unknown
      }
      if (raw?.supplier_id !== rules.supplier_id) return
      const id = raw.external_product_id
      if (typeof id === "string" && EXTERNAL_RECORD_ID.test(id)) {
        if (seenProducts.has(id))
          r.quarantine.errors.push({
            code: "duplicate_external_id",
            path: "external_product_id",
            message:
              "external product id appears earlier in the feed (first wins)",
          })
        seenProducts.add(id)
      }
      if (Array.isArray(raw.variants))
        for (const v of raw.variants as { external_variant_id?: unknown }[]) {
          const vid = v?.external_variant_id
          if (typeof vid === "string" && EXTERNAL_RECORD_ID.test(vid))
            seenVariants.add(vid)
        }
      return
    }
    const p = r.value
    const dupe = (path: string, message: string) =>
      quarantine.push({
        supplier_id: rules.supplier_id,
        external_record_id: p.external_product_id,
        position,
        errors: [{ code: "duplicate_external_id", path, message }],
      })
    if (seenProducts.has(p.external_product_id))
      return dupe(
        "external_product_id",
        "external product id appears earlier in the feed (first wins)"
      )
    const reused = p.variants.find((v) =>
      seenVariants.has(v.external_variant_id)
    )
    if (reused)
      return dupe(
        "variants.external_variant_id",
        "variant external id belongs to an earlier product in the feed"
      )
    seenProducts.add(p.external_product_id)
    p.variants.forEach((v) => seenVariants.add(v.external_variant_id))
    valid.push({ position, product: p, warnings: r.warnings })
  })
  const bySku = new Map<string, Set<number>>()
  for (const v of valid)
    for (const variant of v.product.variants)
      if (variant.sku)
        bySku.set(
          variant.sku,
          (bySku.get(variant.sku) ?? new Set()).add(v.position)
        )
  const clash = new Set<number>()
  for (const positions of bySku.values())
    if (positions.size > 1) positions.forEach((p) => clash.add(p))
  for (const v of valid.filter((x) => clash.has(x.position)))
    quarantine.push({
      supplier_id: rules.supplier_id,
      external_record_id: v.product.external_product_id,
      position: v.position,
      errors: [
        {
          code: "duplicate_sku",
          path: "variants.sku",
          message: "SKU is used by more than one product in the feed",
        },
      ],
    })
  return {
    valid: valid.filter((v) => !clash.has(v.position)),
    quarantine: quarantine.sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0)
    ),
  }
}
