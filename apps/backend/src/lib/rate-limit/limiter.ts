import { MedusaError } from "@medusajs/framework/utils"
import { dailyKeyedHash } from "../privacy"

/**
 * Shared fixed-window rate limiter (docs/architecture/checkout-hardening.md
 * section 4, risk R-024). With REDIS_URL every backend instance shares the
 * counters; without it an in-process store with the same interface is used.
 */

export type HitResult = {
  allowed: boolean
  count: number
  /** Seconds until the current window ends (>= 1). */
  retryAfterSeconds: number
}

/** One atomic "count this hit" operation on a counter with a TTL. */
export interface RateLimitStore {
  /** Increments `key`; starts a window of `windowMs` on the first hit. */
  increment(
    key: string,
    windowMs: number
  ): Promise<{ count: number; ttlMs: number }>
  /** Reads the counter without counting a hit (count 0 when no window). */
  peek?(key: string): Promise<{ count: number; ttlMs: number }>
}

/** What a limiter does when its store fails (Redis down). */
export type FailMode = "open" | "closed"

export type LimiterOptions = {
  /** Short stable name, part of the Redis key (e.g. "start_cart"). */
  name: string
  limit: number
  windowSeconds: number
  failMode: FailMode
}

export class RateLimitUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("rate limit store unavailable")
    this.name = "RateLimitUnavailableError"
    ;(this as { cause?: unknown }).cause = cause
  }
}

export function keyPrefix(
  env: Record<string, string | undefined> = process.env
) {
  const p = env.RATE_LIMIT_PREFIX
  return p && /^[A-Za-z0-9:_-]{1,64}$/.test(p) ? p : "ac:rl"
}

/**
 * Identifiers (IPs, cart ids, refs) are stored as a keyed hash whose key
 * rotates daily, never in clear and never as a plain, guessable SHA-256
 * (AG-015-05). A window that crosses 00:00 UTC simply starts a new counter.
 */
export function hashedKey(prefix: string, name: string, identifier: string) {
  return `${prefix}:${name}:${dailyKeyedHash(identifier)}`
}

export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore,
    readonly options: LimiterOptions,
    private readonly prefix: string = keyPrefix()
  ) {
    if (!/^[a-z0-9_]{1,40}$/.test(options.name)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_ARGUMENT,
        `invalid limiter name ${options.name}`
      )
    }
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_ARGUMENT,
        "limit must be a positive integer"
      )
    }
    if (!Number.isInteger(options.windowSeconds) || options.windowSeconds < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_ARGUMENT,
        "windowSeconds must be a positive integer"
      )
    }
  }

  /**
   * True when `identifier` has already used up its limit in the current
   * window, without counting a hit. A store without `peek` never blocks.
   */
  async isOver(
    identifier: string
  ): Promise<{ over: boolean; retryAfterSeconds: number }> {
    if (!this.store.peek) return { over: false, retryAfterSeconds: 1 }
    const windowMs = this.options.windowSeconds * 1000
    let r: { count: number; ttlMs: number }
    try {
      r = await this.store.peek(
        hashedKey(this.prefix, this.options.name, identifier)
      )
    } catch (e) {
      throw new RateLimitUnavailableError(e)
    }
    const ttlMs = r.ttlMs > 0 ? r.ttlMs : windowMs
    return {
      over: r.count >= this.options.limit,
      retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
    }
  }

  /**
   * Counts one hit for `identifier`. Throws RateLimitUnavailableError when the
   * store fails; callers apply the fail mode (see `decide`).
   */
  async hit(identifier: string): Promise<HitResult> {
    const windowMs = this.options.windowSeconds * 1000
    let r: { count: number; ttlMs: number }
    try {
      r = await this.store.increment(
        hashedKey(this.prefix, this.options.name, identifier),
        windowMs
      )
    } catch (e) {
      throw new RateLimitUnavailableError(e)
    }
    const ttlMs = r.ttlMs > 0 ? r.ttlMs : windowMs
    return {
      allowed: r.count <= this.options.limit,
      count: r.count,
      retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
    }
  }
}

/** Reads a counter without changing it. Returns { count, pttl }. */
export const PEEK_SCRIPT = `
local count = tonumber(redis.call("GET", KEYS[1]) or "0")
local ttl = redis.call("PTTL", KEYS[1])
return { count, ttl }
`

/** In-process store: one process only (local quick start, unit tests). */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, { count: number; until: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Test hook (B153-03): forget every counter. */
  clear(): void {
    this.entries.clear()
  }

  async increment(key: string, windowMs: number) {
    const t = this.now()
    let e = this.entries.get(key)
    if (!e || e.until <= t) {
      e = { count: 0, until: t + windowMs }
      this.entries.set(key, e)
      this.sweep(t)
    }
    e.count += 1
    return { count: e.count, ttlMs: e.until - t }
  }

  async peek(key: string) {
    const t = this.now()
    const e = this.entries.get(key)
    return e && e.until > t
      ? { count: e.count, ttlMs: e.until - t }
      : { count: 0, ttlMs: 0 }
  }

  private sweep(t: number) {
    if (this.entries.size < 10_000) {
      return
    }
    for (const [k, v] of this.entries) {
      if (v.until <= t) {
        this.entries.delete(k)
      }
    }
  }
}

/**
 * INCR and, on the first hit of a window, PEXPIRE, in one atomic script.
 * A counter that somehow lost its TTL gets one again, so no key lives forever.
 * Returns { count, pttl }.
 */
export const INCREMENT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if count == 1 or ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { count, ttl }
`

/** The subset of an ioredis client the store needs (mockable). */
export type RedisLike = {
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>
}

export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly client: () => Promise<RedisLike>) {}

  async peek(key: string) {
    const redis = await this.client()
    const res = (await redis.eval(PEEK_SCRIPT, 1, key)) as [
      number | string,
      number | string,
    ]
    const count = Number(res?.[0])
    const ttlMs = Number(res?.[1])
    if (!Number.isFinite(count) || count < 0) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "unexpected rate limit reply"
      )
    }
    return { count, ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 0 }
  }

  async increment(key: string, windowMs: number) {
    const redis = await this.client()
    const res = (await redis.eval(INCREMENT_SCRIPT, 1, key, windowMs)) as [
      number | string,
      number | string,
    ]
    const count = Number(res?.[0])
    const ttlMs = Number(res?.[1])
    if (!Number.isFinite(count) || count < 1) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "unexpected rate limit reply"
      )
    }
    return { count, ttlMs: Number.isFinite(ttlMs) ? ttlMs : windowMs }
  }
}
