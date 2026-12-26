import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { productSafetySchema } from "../../lib/product-safety"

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
 *
 * One exception (IR-290 H1): `metadata.ac_safety` of the response's own
 * products, i.e. `body.product` and `body.products[]`. It is the GPSR
 * information (manufacturer, EU responsible person, warnings) that Art. 19
 * Regulation (EU) 2023/988 makes every offer show, and the storefront hides
 * a product without it. It passes only as `productSafetySchema` parses it, so
 * an unknown key or an invalid record drops it whole. The same key anywhere
 * else (variants, cart and order lines, nested products) is stripped.
 */

const MAX_DEPTH = 16

/** The one internal metadata key a product response may carry. */
const PUBLIC_SAFETY_KEY = "ac_safety"

/** Where a value sits in the body; only `product` may carry safety data. */
type Position = "body" | "products" | "product" | "other"

/** The position of `body[key]`; everything not named here is `other`. */
function childPosition(
  parent: Position,
  key: string,
  child: unknown
): Position {
  if (parent !== "body") return "other"
  if (key === "product" && !Array.isArray(child)) return "product"
  if (key === "products" && Array.isArray(child)) return "products"
  return "other"
}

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
export function stripInternalStoreFields(value: unknown): unknown {
  return strip(value, 0, "body")
}

function strip(value: unknown, depth: number, at: Position): unknown {
  if (value === null || typeof value !== "object" || value instanceof Date)
    return value
  if (depth > MAX_DEPTH) return null
  if (Array.isArray(value)) {
    return value.map((v) =>
      strip(
        v,
        depth + 1,
        at === "products" && !Array.isArray(v) ? "product" : "other"
      )
    )
  }
  const toJSON = (value as { toJSON?: unknown }).toJSON
  if (typeof toJSON === "function") {
    const plain = toJSON.call(value)
    // A toJSON that returns its own object is filtered by its keys (IR-W2-122 L1).
    if (plain !== value) {
      return strip(plain, depth + 1, Array.isArray(plain) ? "other" : at)
    }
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
          meta[mk] = strip(mv, depth + 2, "other")
        } else if (at === "product" && mk === PUBLIC_SAFETY_KEY) {
          const safety = productSafetySchema.safeParse(mv)
          if (safety.success) meta[mk] = safety.data
        }
      }
      out[k] = meta
      continue
    }
    out[k] = strip(v, depth + 1, childPosition(at, k, v))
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
