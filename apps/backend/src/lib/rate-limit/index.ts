import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../log"
import {
  MemoryRateLimitStore,
  RateLimitUnavailableError,
  RateLimiter,
  RedisRateLimitStore,
  type FailMode,
  type HitResult,
  type LimiterOptions,
  type RateLimitStore,
} from "./limiter"
import { rateLimitRedis } from "./redis"

export { clientIp, clientIpKey, ipRateKey, trustedProxyHops } from "./client-ip"
export {
  MemoryRateLimitStore,
  RateLimiter,
  RedisRateLimitStore,
  RateLimitUnavailableError,
  hashedKey,
  keyPrefix,
} from "./limiter"
export type {
  FailMode,
  HitResult,
  LimiterOptions,
  RateLimitStore,
} from "./limiter"

/**
 * Shared rate limiting (docs/architecture/checkout-hardening.md section 4).
 *
 * - `createLimiter` picks the Redis store when REDIS_URL is set, else an
 *   in-process store (one warning).
 * - `checkLimit` applies the fail mode when the store is down.
 * - `rateLimit` wraps both as a Medusa middleware for any route (the catalogue
 *   import API of AG-003-02 uses it).
 */

type Logger = { warn(m: string): void }

let warnedMemory = false

function defaultStore(logger?: Logger): RateLimitStore {
  const url = process.env.REDIS_URL
  if (url) {
    return new RedisRateLimitStore(() => rateLimitRedis(url))
  }
  if (!warnedMemory) {
    warnedMemory = true
    logger?.warn(
      formatLog("rate-limit", "rate_limit.in_memory", {
        reason: "REDIS_URL not set; limits are per process",
      })
    )
  }
  return memoryStore
}

const memoryStore = new MemoryRateLimitStore()

/** Test hook (B153-03): reset the in-process counters (no effect on Redis). */
export function resetMemoryRateLimits(): void {
  memoryStore.clear()
}

/** Reads a positive integer from env, else the default. */
export function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  const n = raw === undefined || raw === "" ? fallback : Number(raw)
  return Number.isInteger(n) && n >= 1 ? n : fallback
}

/**
 * Capped at 1 hour: counter keys carry a daily-rotating hash (AG-015-05), so
 * at 00:00 UTC every counter restarts. A window of hours would turn that into
 * a daily reset, so the window must stay well below 24 h.
 */
export function windowSeconds(): number {
  return Math.min(envInt("RATE_LIMIT_WINDOW_SECONDS", 60), 3600)
}

/**
 * The store is chosen per call, so REDIS_URL (and the env limits, through
 * the `options` getter) are read at request time, not at import time.
 */
export function createLimiter(
  options: LimiterOptions | (() => LimiterOptions),
  store?: RateLimitStore
) {
  const resolve = typeof options === "function" ? options : () => options
  return {
    get options() {
      return resolve()
    },
    isOver(identifier: string, logger?: Logger) {
      return new RateLimiter(store ?? defaultStore(logger), resolve()).isOver(
        identifier
      )
    },
    hit(identifier: string, logger?: Logger): Promise<HitResult> {
      return new RateLimiter(store ?? defaultStore(logger), resolve()).hit(
        identifier
      )
    },
  }
}

export type Limiter = ReturnType<typeof createLimiter>

export type LimitDecision =
  | { allowed: true; degraded?: boolean }
  | { allowed: false; retryAfterSeconds: number }

/**
 * Counts one hit and decides. Store failure: `open` allows with a warning,
 * `closed` refuses (Retry-After = the window). Logs carry the limiter name
 * only, never the identifier.
 */
export async function checkLimit(
  limiter: Limiter,
  identifier: string,
  logger?: Logger
): Promise<LimitDecision> {
  const { name, failMode, windowSeconds: win } = limiter.options
  try {
    const r = await limiter.hit(identifier, logger)
    return r.allowed
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: r.retryAfterSeconds }
  } catch (e) {
    if (!(e instanceof RateLimitUnavailableError)) {
      throw e
    }
    logger?.warn(
      formatLog("rate-limit", "rate_limit.unavailable", {
        limiter: name,
        fail_mode: failMode,
      })
    )
    return failMode === "open"
      ? { allowed: true, degraded: true }
      : { allowed: false, retryAfterSeconds: win }
  }
}

/**
 * Failure-counting limiters: asks whether the client is already over its
 * limit, without counting a hit. Same fail mode as `checkLimit`.
 */
export async function peekLimit(
  limiter: Limiter,
  identifier: string,
  logger?: Logger
): Promise<LimitDecision> {
  const { name, failMode, windowSeconds: win } = limiter.options
  try {
    const r = await limiter.isOver(identifier, logger)
    return r.over
      ? { allowed: false, retryAfterSeconds: r.retryAfterSeconds }
      : { allowed: true }
  } catch (e) {
    if (!(e instanceof RateLimitUnavailableError)) throw e
    logger?.warn(
      formatLog("rate-limit", "rate_limit.unavailable", {
        limiter: name,
        fail_mode: failMode,
      })
    )
    return failMode === "open"
      ? { allowed: true, degraded: true }
      : { allowed: false, retryAfterSeconds: win }
  }
}

export const RATE_LIMITED_BODY = {
  code: "rate_limited",
  message: "Too many requests",
} as const

/** 429 with Retry-After and no customer data. */
export function sendRateLimited(
  res: MedusaResponse,
  retryAfterSeconds: number
) {
  res.setHeader(
    "Retry-After",
    String(Math.max(1, Math.ceil(retryAfterSeconds)))
  )
  res.status(429).json(RATE_LIMITED_BODY)
}

export type RateLimitMiddlewareOptions = {
  name: string
  /** Hits per window; a function is read per request (env). */
  limit: number | (() => number)
  windowSeconds?: number | (() => number)
  failMode: FailMode
  /** Identifier to count, or null to skip this request. */
  key: (req: MedusaRequest) => string | null | undefined
  /** Test hook: a fixed store instead of Redis/in-memory. */
  store?: RateLimitStore
}

/**
 * Reusable Medusa middleware, e.g.
 * `rateLimit({ name: "catalogue_import_ip", limit: 20, failMode: "closed",
 *   key: (req) => clientIpKey(req) })`.
 */
export function rateLimit(opts: RateLimitMiddlewareOptions) {
  const value = (v: number | (() => number) | undefined, d: number) =>
    typeof v === "function" ? v() : (v ?? d)
  const limiter = createLimiter(
    () => ({
      name: opts.name,
      limit: value(opts.limit, 1),
      windowSeconds: value(opts.windowSeconds, windowSeconds()),
      failMode: opts.failMode,
    }),
    opts.store
  )
  return async function rateLimitMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const id = opts.key(req)
    if (!id) {
      return next()
    }
    let logger: Logger | undefined
    try {
      logger = req.scope?.resolve(ContainerRegistrationKeys.LOGGER) as Logger
    } catch {
      logger = undefined
    }
    const d = await checkLimit(limiter, id, logger)
    if (!d.allowed) {
      sendRateLimited(res, d.retryAfterSeconds)
      return
    }
    return next()
  }
}
