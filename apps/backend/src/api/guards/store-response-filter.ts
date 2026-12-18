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

/** The pre-B127-07 default import handle `imp-<source>-<supplier id>`. */
const LEGACY_HANDLE = /^imp-[a-z0-9]/

/** True for a metadata key that only the backend may read. */
export function isInternalMetadataKey(key: string): boolean {
  return key.toLowerCase().startsWith("ac_")
}

/**
 * A copy of `value` without supplier ids and internal metadata. Fails
 * closed: a subtree deeper than MAX_DEPTH is dropped, never passed through
 * (IR-W2-118 L1). Objects with `toJSON` (Date, BigNumber, ORM entities) are
 * filtered as they would serialise, and other class instances by their own
 * enumerable keys, as JSON.stringify does (L2).
 */
export function stripInternalStoreFields(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object" || value instanceof Date)
    return value
  if (depth > MAX_DEPTH) return null
  if (Array.isArray(value)) {
    return value.map((v) => stripInternalStoreFields(v, depth + 1))
  }
  const toJSON = (value as { toJSON?: unknown }).toJSON
  if (typeof toJSON === "function") {
    const plain = toJSON.call(value)
    // A toJSON that returns its own object is filtered by its keys (IR-W2-122 L1).
    if (plain !== value) return stripInternalStoreFields(plain, depth + 1)
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === "external_id") continue
    if (k === "toJSON" && typeof v === "function") continue
    // Line-item snapshots keep the old import handle, which holds the
    // supplier id (IR-W2-122 L2): drop it, nothing in the storefront uses it.
    if (
      k === "product_handle" &&
      typeof v === "string" &&
      LEGACY_HANDLE.test(v)
    ) {
      out[k] = null
      continue
    }
    if (
      k === "metadata" &&
      v !== null &&
      typeof v === "object" &&
      !Array.isArray(v)
    ) {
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
