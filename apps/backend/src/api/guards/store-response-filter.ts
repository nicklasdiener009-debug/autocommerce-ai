import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

/**
 * Store-API response filter (B125-02).
 *
 * Medusa's own store routes return supplier data that the catalogue import
 * writes: `product.external_id` (`<source>:<supplier id>`),
 * `product.metadata.ac_import` (source and supplier id) and
 * `variant.metadata.ac_external_id` (supplier variant id). `*variants` in
 * the default product fields and `items.product` / `items.variant` in cart
 * responses carry them without being asked, and `fields=+external_id` or
 * `+metadata` asks for them outright. Shoppers and competitors must not see
 * which supplier a product comes from.
 *
 * Every JSON body on `/store/*` therefore loses each `external_id` key and
 * each `ac_*` key inside a `metadata` object, at any depth. Other metadata
 * (image `alt`, product `brand`) stays.
 */

const MAX_DEPTH = 16

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** True for a metadata key that only the backend may read. */
export function isInternalMetadataKey(key: string): boolean {
  return key.toLowerCase().startsWith("ac_")
}

/** A copy of `value` without supplier ids and internal metadata. */
export function stripInternalStoreFields(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return value
  if (Array.isArray(value)) {
    return value.map((v) => stripInternalStoreFields(v, depth + 1))
  }
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === "external_id") continue
    if (k === "metadata" && isPlainObject(v)) {
      const meta: Record<string, unknown> = {}
      for (const [mk, mv] of Object.entries(v)) {
        if (!isInternalMetadataKey(mk)) {
          meta[mk] = stripInternalStoreFields(mv, depth + 2)
        }
      }
      out[k] = meta
      continue
    }
    out[k] = stripInternalStoreFields(v, depth + 1)
  }
  return out
}

/** Wraps `res.json` so every store response body is filtered. */
export function storeResponseFilter(
  _req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const json = res.json.bind(res)
  res.json = ((body: unknown) =>
    json(stripInternalStoreFields(body))) as typeof res.json
  next()
}
