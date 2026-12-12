import { createHash } from "node:crypto"

/**
 * Short-lived cache for the public catalogue reads `GET /store/products` and
 * `GET /store/products/:id` (AG-015-46, docs/operations/load-test-reads.md
 * finding 2). Medusa spends about 35 to 40 ms of CPU per product read, so one
 * backend process served about 26 list reads/s. Anonymous reads are the same
 * for every shopper of a store, so a response is kept for at most
 * `STORE_READ_CACHE_TTL_MS` (default 10 s, never above 30 s).
 *
 * Safety rules, each covered by a test:
 * - The key holds the sales channels of the validated publishable key, the key
 *   itself, the locale, the path and the sorted query, so one store's request
 *   can never be answered with another store's data.
 * - Requests that carry credentials (Authorization header or any cookie) are
 *   never cached: Medusa may price them for a customer group.
 * - Only 200 responses are stored. Memory is bounded by entry count and bytes.
 * - Any product, variant, price, stock, channel, region, tax, store or
 *   translation event clears every process: a Redis generation counter is
 *   bumped and each process compares it at most once a second. A fill is
 *   stored only if the counter is unchanged when its answer is ready. While
 *   the counter cannot be read or bumped the cache is off (uncached).
 */

export const MAX_TTL_MS = 30_000
export const DEFAULT_TTL_MS = 10_000
export const DEFAULT_MAX_ENTRIES = 500
export const DEFAULT_MAX_BYTES = 32 * 1024 * 1024
export const GENERATION_CHECK_MS = 1_000
export const GENERATION_KEY = "ac:store-read-cache:gen"

export type CacheEntry = {
  body: string
  bytes: number
  storedAt: number
}

/** Shared invalidation counter (Redis in production, memory in tests). */
export interface GenerationStore {
  get(): Promise<string | null>
  bump(): Promise<void>
}

export type CacheOptions = {
  ttlMs: number
  maxEntries: number
  maxBytes: number
  generations?: GenerationStore | null
  now?: () => number
  /** Longest a follower waits for the request that fills its key. */
  followerWaitMs?: number
}

/** Reads a TTL from env: 0 disables, values above 30 s are clamped. */
export function ttlFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TTL_MS
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return DEFAULT_TTL_MS
  return Math.min(Math.floor(n), MAX_TTL_MS)
}

export type KeyParts = {
  path: string
  /** Raw query string without the leading `?`. */
  query: string
  publishableKey: string
  salesChannelIds: string[]
  locale: string | undefined
}

/** A stable key: query parameters are sorted, so their order never matters. */
export function cacheKey(p: KeyParts): string {
  const params = new URLSearchParams(p.query)
  const sorted = [...params.entries()].sort(([a, av], [b, bv]) =>
    a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1
  )
  const raw = JSON.stringify([
    p.path,
    sorted,
    p.publishableKey,
    [...p.salesChannelIds].sort(),
    p.locale ?? "",
  ])
  return createHash("sha256").update(raw).digest("base64url")
}

/** Bounded LRU with TTL, request coalescing and cross-process invalidation. */
export class StoreReadCache {
  readonly ttlMs: number
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly generations: GenerationStore | null
  private readonly now: () => number
  readonly followerWaitMs: number
  private readonly entries = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<CacheEntry | null>>()
  private bytes = 0
  /** Local generation: bumped on every clear, so a fill started before a
   * clear is never stored after it. */
  private localGen = 0
  private sharedGen: string | null | undefined = undefined
  private lastCheck = -Infinity
  private checking: Promise<void> | null = null

  constructor(o: CacheOptions) {
    this.ttlMs = Math.min(Math.max(0, o.ttlMs), MAX_TTL_MS)
    this.maxEntries = Math.max(1, o.maxEntries)
    this.maxBytes = Math.max(1, o.maxBytes)
    this.generations = o.generations ?? null
    this.now = o.now ?? Date.now
    this.followerWaitMs = o.followerWaitMs ?? this.ttlMs
  }

  /** False while the last shared-counter read or bump failed. */
  private healthy = true

  get enabled(): boolean {
    return this.ttlMs > 0
  }

  /**
   * Enabled and the shared counter is reachable. When the counter cannot be
   * read or bumped other processes may hold entries this one cannot clear, so
   * the cache fails open to uncached until a read succeeds again.
   */
  get usable(): boolean {
    return this.enabled && this.healthy
  }

  private markUnhealthy(): void {
    this.healthy = false
    this.clear()
  }

  get size(): number {
    return this.entries.size
  }

  get totalBytes(): number {
    return this.bytes
  }

  generation(): number {
    return this.localGen
  }

  /** A fresh entry, or undefined. Expired entries are dropped. */
  get(key: string): CacheEntry | undefined {
    const e = this.entries.get(key)
    if (!e) return undefined
    if (this.now() - e.storedAt >= this.ttlMs) {
      this.delete(key)
      return undefined
    }
    // Refresh recency.
    this.entries.delete(key)
    this.entries.set(key, e)
    return e
  }

  /** Stores `body` unless a clear happened since `gen` or it is too large. */
  set(key: string, body: string, gen: number): CacheEntry | null {
    if (!this.usable || gen !== this.localGen) return null
    const bytes = Buffer.byteLength(body)
    if (bytes > this.maxBytes / 4) return null
    this.delete(key)
    const entry: CacheEntry = { body, bytes, storedAt: this.now() }
    this.entries.set(key, entry)
    this.bytes += bytes
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string
      this.delete(oldest)
    }
    return entry
  }

  pending(key: string): Promise<CacheEntry | null> | undefined {
    return this.inflight.get(key)
  }

  /** Registers the one fill for `key`; returns the settle function. */
  startFill(key: string): (entry: CacheEntry | null) => void {
    let settle!: (e: CacheEntry | null) => void
    const p = new Promise<CacheEntry | null>((r) => (settle = r))
    this.inflight.set(key, p)
    let done = false
    return (entry) => {
      if (done) return
      done = true
      if (this.inflight.get(key) === p) this.inflight.delete(key)
      settle(entry)
    }
  }

  /** Drops everything in this process. */
  clear(): void {
    this.entries.clear()
    this.inflight.clear()
    this.bytes = 0
    this.localGen++
  }

  /** Clears this process and tells every other process (shared counter). */
  async invalidate(): Promise<void> {
    this.clear()
    if (!this.generations) return
    try {
      await this.generations.bump()
    } catch (e) {
      // Other processes cannot learn about this change: stop caching here
      // until the counter answers again.
      this.markUnhealthy()
      throw e
    }
  }

  /**
   * Reads the shared counter now (no throttle), for a fill that is about to
   * be stored. False when it changed since the last check (the cache is
   * cleared, so a response computed before the change is not stored) or when
   * the counter cannot be read.
   */
  async verifyShared(): Promise<boolean> {
    if (!this.generations) return true
    try {
      const g = await this.generations.get()
      const same = this.sharedGen === undefined || g === this.sharedGen
      this.sharedGen = g
      this.healthy = true
      if (!same) this.clear()
      return same
    } catch {
      this.markUnhealthy()
      return false
    }
  }

  /**
   * Compares the shared counter at most once per GENERATION_CHECK_MS and
   * clears on change. A failing store keeps the local entries: the TTL
   * (30 s at most) still bounds staleness.
   */
  async sync(): Promise<void> {
    if (!this.generations) return
    const t = this.now()
    if (t - this.lastCheck < GENERATION_CHECK_MS) return
    if (this.checking) return this.checking
    this.lastCheck = t
    this.checking = (async () => {
      try {
        const g = await this.generations!.get()
        // A change, or a counter that was away (events may have been missed),
        // clears everything.
        if (
          !this.healthy ||
          (this.sharedGen !== undefined && g !== this.sharedGen)
        )
          this.clear()
        this.sharedGen = g
        this.healthy = true
      } catch {
        this.markUnhealthy()
      } finally {
        this.checking = null
      }
    })()
    return this.checking
  }

  private delete(key: string): void {
    const e = this.entries.get(key)
    if (!e) return
    this.entries.delete(key)
    this.bytes -= e.bytes
  }
}

/** In-memory counter (tests, and single-process runs without Redis). */
export class MemoryGenerationStore implements GenerationStore {
  value = 0
  async get(): Promise<string> {
    return String(this.value)
  }
  async bump(): Promise<void> {
    this.value++
  }
}

type RedisCounter = {
  get(key: string): Promise<string | null>
  incr(key: string): Promise<number>
}

/** Counter in Redis, shared by the server and worker processes. */
export function redisGenerationStore(
  client: () => Promise<RedisCounter>
): GenerationStore {
  return {
    async get() {
      return (await client()).get(GENERATION_KEY)
    },
    async bump() {
      await (await client()).incr(GENERATION_KEY)
    },
  }
}
