import type { MedusaRequest } from "@medusajs/framework/http"
import {
  clientIpKey,
  createLimiter,
  envInt,
  rateLimit,
  windowSeconds,
} from "../../../../lib/rate-limit"

export const FEED_PATH = "/store/ac/feed"

/**
 * Feed requests per window and client IP (IR-W2-97 F-1, env FEED_RATE_LIMIT,
 * default 20). Every request rebuilds the whole catalogue and price list, so
 * the public, key-only route must not run unbounded. Fails closed like the
 * other public abuse limits.
 */
export const feedIpLimit = () => envInt("FEED_RATE_LIMIT", 20)
export const feedIpKey = (req: MedusaRequest) => clientIpKey(req)
export const feedRateLimit = rateLimit({
  name: "store_feed_ip",
  limit: feedIpLimit,
  failMode: "closed",
  key: feedIpKey,
})

/**
 * Feed builds per window and store (env FEED_STORE_RATE_LIMIT, default 60):
 * a ceiling that many IPs together cannot pass. Counted only once the store
 * is open for publication, right before the catalogue scan.
 */
export const feedStoreLimiter = createLimiter(() => ({
  name: "store_feed_store",
  limit: envInt("FEED_STORE_RATE_LIMIT", 60),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))
