import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { envInt } from "../../lib/rate-limit"
import { rateLimitRedis } from "../../lib/rate-limit/redis"
import {
  cacheKey,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_ENTRIES,
  redisGenerationStore,
  StoreReadCache,
  ttlFromEnv,
  type CacheEntry,
} from "../../lib/store-read-cache"

/**
 * Catalogue read cache for `GET /store/products` and `/store/products/:id`
 * (AG-015-46). Rules and limits: `src/lib/store-read-cache`. Runs after
 * Medusa's publishable key and locale middlewares (registered on `/store`
 * before every project middleware), so `req.publishable_key_context` holds a
 * validated, unrevoked key and its sales channels.
 *
 * Response headers: `x-ac-cache: hit | miss | shared | bypass`. Cached and
 * cacheable responses carry `Cache-Control: public, max-age=0,
 * s-maxage=<ttl>, stale-while-revalidate=<ttl>` and `Vary` on the key and
 * locale headers, for a reverse proxy that caches; everything else gets
 * `private, no-store`.
 *
 * Wiring: `src/api/middlewares.ts`, after `capStorePagination`.
 */

export const STORE_READ_CACHE_PATHS = [
  "/store/products",
  "/store/products/:id",
] as const

const VARY = "x-publishable-api-key, x-medusa-locale, Authorization, Cookie"
const NO_STORE = "private, no-store"

let instance: StoreReadCache | null = null

/** The process-wide cache, built from env on first use. */
export function storeReadCache(): StoreReadCache {
  if (!instance) {
    const url = process.env.REDIS_URL
    instance = new StoreReadCache({
      ttlMs: ttlFromEnv(process.env.STORE_READ_CACHE_TTL_MS),
      maxEntries: envInt("STORE_READ_CACHE_MAX_ENTRIES", DEFAULT_MAX_ENTRIES),
      maxBytes: envInt("STORE_READ_CACHE_MAX_BYTES", DEFAULT_MAX_BYTES),
      generations: url
        ? redisGenerationStore(() => rateLimitRedis(url) as any)
        : null,
    })
  }
  return instance
}

/** Replaces the process cache (tests). */
export function setStoreReadCacheForTests(c: StoreReadCache | null): void {
  instance = c
}

function publicControl(ttlMs: number): string {
  const s = Math.max(1, Math.floor(ttlMs / 1000))
  return `public, max-age=0, s-maxage=${s}, stale-while-revalidate=${s}`
}

/** Requests that may be personal: credentials of any kind. */
export function carriesCredentials(req: MedusaRequest): boolean {
  const h = req.headers ?? {}
  return Boolean(h.authorization || h.cookie)
}

function serve(
  res: MedusaResponse,
  entry: CacheEntry,
  how: "hit" | "shared",
  ttlMs: number,
  now: number
): void {
  res.status(200)
  res.setHeader("Content-Type", "application/json; charset=utf-8")
  res.setHeader("Cache-Control", publicControl(ttlMs))
  res.setHeader("Vary", VARY)
  res.setHeader("Age", String(Math.floor((now - entry.storedAt) / 1000)))
  res.setHeader("x-ac-cache", how)
  res.send(entry.body)
}

export function makeStoreReadCacheMiddleware(get: () => StoreReadCache) {
  return async function storeReadCacheMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const cache = get()
    if (!cache.enabled || req.method !== "GET") return next()

    const ctx = (req as any).publishable_key_context as
      | { key?: string; sales_channel_ids?: string[] }
      | undefined
    if (carriesCredentials(req) || !ctx?.key || !ctx.sales_channel_ids) {
      res.setHeader("Cache-Control", NO_STORE)
      res.setHeader("x-ac-cache", "bypass")
      return next()
    }

    await cache.sync()
    const url = req.originalUrl ?? req.url ?? ""
    const q = url.indexOf("?")
    const key = cacheKey({
      path: req.path,
      query: q === -1 ? "" : url.slice(q + 1),
      publishableKey: ctx.key,
      salesChannelIds: ctx.sales_channel_ids,
      locale: (req as any).locale,
    })

    const hit = cache.get(key)
    if (hit) return serve(res, hit, "hit", cache.ttlMs, Date.now())

    const waiting = cache.pending(key)
    if (waiting) {
      const entry = await waiting
      if (entry) return serve(res, entry, "shared", cache.ttlMs, Date.now())
      // The fill failed or was not cacheable: compute our own answer.
      res.setHeader("x-ac-cache", "miss")
      return next()
    }

    const gen = cache.generation()
    const settle = cache.startFill(key)
    res.on("close", () => settle(null))
    const json = res.json.bind(res)
    res.json = ((body: unknown) => {
      let entry: CacheEntry | null = null
      if (res.statusCode === 200) {
        try {
          entry = cache.set(key, JSON.stringify(body), gen)
        } catch {
          entry = null
        }
        res.setHeader("Cache-Control", publicControl(cache.ttlMs))
        res.setHeader("Vary", VARY)
      } else {
        res.setHeader("Cache-Control", NO_STORE)
      }
      settle(entry)
      return json(body)
    }) as typeof res.json
    res.setHeader("x-ac-cache", "miss")
    return next()
  }
}

export const storeReadCacheMiddleware = makeStoreReadCacheMiddleware(
  storeReadCache
)
