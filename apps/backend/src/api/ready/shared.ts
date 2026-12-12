import { clientIpKey, envInt, rateLimit } from "../../lib/rate-limit"

export const READY_PATH = "/ready"

/**
 * Public probe, so rate limited per IP (AG-015-21). Fail open: a Redis outage
 * must not turn the readiness probe into a 429.
 */
export const readyRateLimit = rateLimit({
  name: "ready_ip",
  limit: () => envInt("READY_RATE_LIMIT", 60),
  failMode: "open",
  key: (req) => clientIpKey(req),
})
