import {
  cacheKey,
  DEFAULT_TTL_MS,
  GENERATION_CHECK_MS,
  MAX_TTL_MS,
  MemoryGenerationStore,
  StoreReadCache,
  ttlFromEnv,
  type KeyParts,
} from ".."

/** AG-015-46 cache core: keys, TTL, bounds, coalescing, invalidation. */

const base: KeyParts = {
  path: "/store/products",
  query: "limit=50&region_id=reg_nl&fields=handle",
  publishableKey: "pk_" + "a".repeat(20),
  salesChannelIds: ["sc_a"],
  locale: "nl-NL",
}

function make(
  over: Partial<ConstructorParameters<typeof StoreReadCache>[0]> = {}
) {
  let t = 1_000_000
  const clock = { now: () => t, advance: (ms: number) => (t += ms) }
  const cache = new StoreReadCache({
    ttlMs: 10_000,
    maxEntries: 100,
    maxBytes: 1_000_000,
    now: clock.now,
    ...over,
  })
  return { cache, clock }
}

describe("ttlFromEnv", () => {
  it("defaults, clamps to 30 s and allows 0 to disable", () => {
    expect(ttlFromEnv(undefined)).toBe(DEFAULT_TTL_MS)
    expect(ttlFromEnv("")).toBe(DEFAULT_TTL_MS)
    expect(ttlFromEnv("abc")).toBe(DEFAULT_TTL_MS)
    expect(ttlFromEnv("-5")).toBe(DEFAULT_TTL_MS)
    expect(ttlFromEnv("0")).toBe(0)
    expect(ttlFromEnv("5000")).toBe(5000)
    expect(ttlFromEnv("600000")).toBe(MAX_TTL_MS)
  })

  it("never keeps a TTL above 30 s even when constructed directly", () => {
    expect(make({ ttlMs: 120_000 }).cache.ttlMs).toBe(MAX_TTL_MS)
  })
})

describe("cacheKey", () => {
  it("ignores query parameter order", () => {
    expect(cacheKey(base)).toBe(
      cacheKey({ ...base, query: "fields=handle&region_id=reg_nl&limit=50" })
    )
  })

  it("differs per store channel, key, region, currency, locale, path and query", () => {
    const k = cacheKey(base)
    const variants: Partial<KeyParts>[] = [
      { salesChannelIds: ["sc_b"] },
      { salesChannelIds: ["sc_a", "sc_b"] },
      { publishableKey: "pk_" + "b".repeat(20) },
      { query: "limit=50&region_id=reg_de&fields=handle" },
      { query: base.query + "&currency_code=eur" },
      { locale: "de-DE" },
      { locale: undefined },
      { path: "/store/products/prod_1" },
      { query: "limit=50&region_id=reg_nl&fields=handle&handle=x" },
    ]
    for (const v of variants) expect(cacheKey({ ...base, ...v })).not.toBe(k)
  })

  it("does not depend on channel order", () => {
    expect(cacheKey({ ...base, salesChannelIds: ["b", "a"] })).toBe(
      cacheKey({ ...base, salesChannelIds: ["a", "b"] })
    )
  })
})

describe("StoreReadCache", () => {
  it("serves until the TTL ends, then drops the entry", () => {
    const { cache, clock } = make()
    cache.set("k", "{}", cache.generation())
    expect(cache.get("k")?.body).toBe("{}")
    clock.advance(9_999)
    expect(cache.get("k")).toBeDefined()
    clock.advance(1)
    expect(cache.get("k")).toBeUndefined()
    expect(cache.size).toBe(0)
    expect(cache.totalBytes).toBe(0)
  })

  it("stores nothing when disabled", () => {
    const { cache } = make({ ttlMs: 0 })
    expect(cache.enabled).toBe(false)
    expect(cache.set("k", "{}", cache.generation())).toBeNull()
  })

  it("evicts the least recently used entry by count", () => {
    const { cache } = make({ maxEntries: 2 })
    const g = cache.generation()
    cache.set("a", "1", g)
    cache.set("b", "2", g)
    cache.get("a") // a is now newest
    cache.set("c", "3", g)
    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("a")).toBeDefined()
    expect(cache.get("c")).toBeDefined()
  })

  it("bounds memory by bytes and skips oversized bodies", () => {
    const { cache } = make({ maxBytes: 400 })
    const g = cache.generation()
    expect(cache.set("big", "x".repeat(101), g)).toBeNull()
    for (let i = 0; i < 10; i++) cache.set(`k${i}`, "y".repeat(100), g)
    expect(cache.totalBytes).toBeLessThanOrEqual(400)
    expect(cache.size).toBe(4)
  })

  it("never stores a fill that started before a clear", () => {
    const { cache } = make()
    const g = cache.generation()
    cache.clear()
    expect(cache.set("k", "{}", g)).toBeNull()
    expect(cache.get("k")).toBeUndefined()
  })

  it("shares one fill between concurrent requests", async () => {
    const { cache } = make()
    const settle = cache.startFill("k")
    const waiter = cache.pending("k")!
    const entry = cache.set("k", "{}", cache.generation())
    settle(entry)
    settle(null) // second settle is ignored
    await expect(waiter).resolves.toBe(entry)
    expect(cache.pending("k")).toBeUndefined()
  })

  it("invalidate clears this process and bumps the shared counter", async () => {
    const gens = new MemoryGenerationStore()
    const { cache } = make({ generations: gens })
    cache.set("k", "{}", cache.generation())
    await cache.invalidate()
    expect(cache.size).toBe(0)
    expect(gens.value).toBe(1)
  })

  it("another process's bump clears this one at the next check", async () => {
    const gens = new MemoryGenerationStore()
    const a = make({ generations: gens })
    const b = make({ generations: gens })
    await b.cache.sync()
    b.cache.set("k", "{}", b.cache.generation())
    await a.cache.invalidate()
    // Within the check interval the counter is not read again.
    await b.cache.sync()
    expect(b.cache.get("k")).toBeDefined()
    b.clock.advance(GENERATION_CHECK_MS)
    await b.cache.sync()
    expect(b.cache.get("k")).toBeUndefined()
  })

  it("turns off and drops entries when the shared counter is unreachable", async () => {
    let down = false
    const { cache, clock } = make({
      generations: {
        get: async () => {
          if (down) throw new Error("down")
          return "1"
        },
        bump: async () => undefined,
      },
    })
    await cache.sync()
    cache.set("k", "{}", cache.generation())
    down = true
    clock.advance(GENERATION_CHECK_MS)
    await expect(cache.sync()).resolves.toBeUndefined()
    expect(cache.usable).toBe(false)
    expect(cache.enabled).toBe(true)
    expect(cache.get("k")).toBeUndefined()
    expect(cache.set("k2", "{}", cache.generation())).toBeNull()
    // Back again: usable, and anything from before the outage is gone.
    down = false
    clock.advance(GENERATION_CHECK_MS)
    await cache.sync()
    expect(cache.usable).toBe(true)
    expect(cache.set("k3", "{}", cache.generation())).not.toBeNull()
  })

  it("turns off when the bump fails, and verifyShared detects a change", async () => {
    const gens = new MemoryGenerationStore()
    const failing = {
      get: () => gens.get(),
      bump: () => Promise.reject(new Error("down")),
    }
    const a = make({ generations: failing })
    await expect(a.cache.invalidate()).rejects.toThrow("down")
    expect(a.cache.usable).toBe(false)

    const b = make({ generations: gens })
    await b.cache.sync()
    expect(await b.cache.verifyShared()).toBe(true)
    gens.value++
    const gen = b.cache.generation()
    expect(await b.cache.verifyShared()).toBe(false)
    expect(b.cache.set("k", "{}", gen)).toBeNull() // cleared by the change
  })
})
