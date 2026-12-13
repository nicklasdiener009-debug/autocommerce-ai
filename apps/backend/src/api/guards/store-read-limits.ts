import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { clientIpKey, envInt, rateLimit } from "../../lib/rate-limit"

/**
 * Read-path protections for the public store API (B131-07, from the B128-06
 * load baseline): a limit on cart creation, a page-size cap on catalogue
 * lists. No Cache-Control is set on public catalogue reads (decision B153-04:
 * caching stays with the CDN and the in-process store read cache).
 */

/** Cart creations per window and client IP (env CART_CREATE_RATE_LIMIT, default 60). */
export const cartCreateRateLimit = rateLimit({
  name: "cart_create_ip",
  limit: () => envInt("CART_CREATE_RATE_LIMIT", 60),
  failMode: "open",
  key: (req: MedusaRequest) => clientIpKey(req),
})

/** Largest catalogue page a client may ask for (env STORE_MAX_PAGE_SIZE, default 100). */
export const maxPageSize = () => envInt("STORE_MAX_PAGE_SIZE", 100)

function clamp(q: Record<string, unknown> | undefined, max: number) {
  if (!q || q.limit === undefined) return
  const n = Number(q.limit)
  if (Number.isFinite(n) && n > max) {
    q.limit = typeof q.limit === "number" ? max : String(max)
  }
}

/** Clamps `limit` (never rejects, so existing clients keep working). */
export function capCatalogueLimit(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  const max = maxPageSize()
  clamp(req.query as Record<string, unknown>, max)
  clamp(
    (req as unknown as { validatedQuery?: Record<string, unknown> })
      .validatedQuery,
    max
  )
  // Medusa's list handlers page with queryConfig.pagination.take.
  const pg = (
    req as unknown as { queryConfig?: { pagination?: { take?: number } } }
  ).queryConfig?.pagination
  if (pg && typeof pg.take === "number" && pg.take > max) pg.take = max
  next()
}
