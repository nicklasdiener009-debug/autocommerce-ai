import {
  validateCostObservation,
  validateProduct,
  validateStockObservation,
  type CanonicalRules,
} from "../canonical"
import type {
  Attribute,
  CanonicalProduct,
  CostObservation,
  MapContext,
  MapResult,
  Money,
  QuarantineCode,
  QuarantinedRecord,
} from "../contract"
import { parseHostList } from "../http"
import { NormaliseError, normaliseAttributes, parseMoney } from "../normalise"
import type { MapperHooks } from "./mapper"

/**
 * The default normalise-and-validate step behind the RecordMapper (contract
 * v1.2, review AG8-30). For every RAW candidate it:
 * 1. parses money text with the supplier's separators (`parseMoney`, so "12"
 *    with a "," decimal separator is 1200 minor units, never 12);
 * 2. normalises attribute names, units and numbers with the supplier's
 *    number format (`normaliseAttributes`), because the canonical validator
 *    re-checks attributes with "." decimals only;
 * 3. runs AG-004-04's canonical validator (`validateProduct`,
 *    `validateStockObservation`, `validateCostObservation`), which also
 *    normalises text, GTINs and stock.
 * Anything that fails becomes a quarantine; nothing RAW is returned.
 */

type Rules = CanonicalRules

function rulesFor(ctx: MapContext, imageHosts: readonly string[]): Rules {
  return {
    supplier_id: ctx.supplier.id,
    currencies: ctx.supplier.currencies,
    image_hosts: imageHosts,
    ...(ctx.supplier.mapping.attribute_keys
      ? { attribute_keys: ctx.supplier.mapping.attribute_keys }
      : {}),
  }
}

class Collected {
  errors: QuarantinedRecord["errors"] = []
  warnings: string[] = []
  run<T>(path: string, fn: () => T): T | undefined {
    try {
      return fn()
    } catch (e) {
      if (!(e instanceof NormaliseError)) throw e
      this.errors.push({ code: e.code, path, message: e.message })
      return undefined
    }
  }
}

function moneyFrom(
  c: Collected,
  path: string,
  raw: Money | undefined,
  ctx: MapContext
): Money | undefined {
  if (!raw) return undefined
  const m = ctx.supplier.mapping
  return c.run(path, () =>
    parseMoney(raw.amount_minor, raw.currency, {
      decimal_separator: m.decimal_separator,
      thousands_separator: m.thousands_separator ?? "",
      allowed_currencies: ctx.supplier.currencies,
    })
  )
}

function attributesFrom(
  c: Collected,
  path: string,
  list: Attribute[],
  ctx: MapContext
): Attribute[] {
  if (!list.length) return []
  const m = ctx.supplier.mapping
  const r = c.run(path, () =>
    normaliseAttributes(
      list.map((a) => ({ name: a.key, value: a.value, original: a.original })),
      m.attribute_keys ?? {},
      {
        format: {
          decimal_separator: m.decimal_separator,
          thousands_separator: m.thousands_separator ?? "",
        },
      }
    )
  )
  if (!r) return []
  for (const w of r.warnings) c.warnings.push(`${path}: ${w}`)
  return r.attributes
}

function quarantine<T>(
  ctx: MapContext,
  externalId: string,
  c: Collected
): MapResult<T> {
  return {
    ok: false,
    quarantine: {
      supplier_id: ctx.supplier.id,
      external_record_id: externalId,
      errors: c.errors.slice(0, 20),
    },
  }
}

function withWarnings<T>(r: MapResult<T>, warnings: string[]): MapResult<T> {
  return r.ok ? { ...r, warnings: [...warnings, ...r.warnings] } : r
}

export function createNormalisingHooks(opts: {
  imageHosts: readonly string[]
}): Required<MapperHooks> {
  return {
    product(p, ctx) {
      const c = new Collected()
      const candidate: CanonicalProduct = {
        ...p,
        attributes: attributesFrom(c, "attributes", p.attributes, ctx),
        variants: p.variants.map((v, i) => {
          const at = `variants.${i}`
          const cost = moneyFrom(c, `${at}.cost`, v.cost, ctx)
          const rrp = moneyFrom(c, `${at}.rrp`, v.rrp, ctx)
          const { cost: _c, rrp: _r, ...rest } = v
          return {
            ...rest,
            attributes: attributesFrom(
              c,
              `${at}.attributes`,
              v.attributes,
              ctx
            ),
            ...(cost ? { cost } : {}),
            ...(rrp ? { rrp } : {}),
          }
        }),
      }
      if (c.errors.length) return quarantine(ctx, p.external_product_id, c)
      return withWarnings(
        validateProduct(candidate, rulesFor(ctx, opts.imageHosts)),
        c.warnings
      )
    },

    stock(o, ctx) {
      return validateStockObservation(o, rulesFor(ctx, opts.imageHosts))
    },

    cost(o, ctx) {
      const c = new Collected()
      const cost = moneyFrom(c, "cost", o.cost, ctx)
      const rrp = moneyFrom(c, "rrp", o.rrp, ctx)
      if (c.errors.length || !cost) {
        if (!c.errors.length)
          c.errors.push({
            code: "missing_required" as QuarantineCode,
            path: "cost",
            message: "cost is missing",
          })
        return quarantine(ctx, o.external_variant_id, c)
      }
      const { rrp: _r, ...rest } = o
      const candidate: CostObservation = {
        ...rest,
        cost,
        ...(rrp ? { rrp } : {}),
      }
      return validateCostObservation(candidate, rulesFor(ctx, opts.imageHosts))
    },
  }
}

/** Hooks with image hosts from CATALOGUE_IMAGE_HOSTS (the catalogue import allow-list). */
export function defaultNormalisingHooks(
  env: Record<string, string | undefined> = process.env
): Required<MapperHooks> {
  return createNormalisingHooks({
    imageHosts: parseHostList(env.CATALOGUE_IMAGE_HOSTS),
  })
}
