import { EventEmitter } from "node:events"
import {
  makeStoreReadCacheMiddleware,
  setStoreReadCacheForTests,
  storeReadCache,
} from "../store-read-cache"
import {
  MemoryGenerationStore,
  StoreReadCache,
} from "../../../lib/store-read-cache"
import storeReadCacheInvalidate, {
  config as subscriberConfig,
} from "../../../subscribers/store-read-cache-invalidate"

/**
 * AG-015-46 middleware with fake requests: per-store isolation, no caching of
 * credentialed or failed responses, coalescing and event invalidation. The
 * HTTP spec (integration-tests/http/store-read-cache.spec.ts) runs it for real.
 */

const KEY_A = "pk_" + "a".repeat(24)
const KEY_B = "pk_" + "b".repeat(24)

function res() {
  const r: any = new EventEmitter()
  r.statusCode = 200
  r.headers = {} as Record<string, string>
  r.status = (c: number) => ((r.statusCode = c), r)
  r.setHeader = (k: string, v: string) => (r.headers[k.toLowerCase()] = v)
  r.json = (b: unknown) => ((r.body = b), r)
  r.send = (b: string) => ((r.sent = b), r)
  return r
}

function req(over: Record<string, any> = {}): any {
  return {
    method: "GET",
    path: "/store/products",
    originalUrl: "/store/products?limit=50&region_id=reg_nl",
    headers: {},
    publishable_key_context: { key: KEY_A, sales_channel_ids: ["sc_a"] },
    locale: "nl-NL",
    ...over,
  }
}

function storeB(over: Record<string, any> = {}) {
  return req({
    publishable_key_context: { key: KEY_B, sales_channel_ids: ["sc_b"] },
    ...over,
  })
}

let cache: StoreReadCache
let mw: ReturnType<typeof makeStoreReadCacheMiddleware>

beforeEach(() => {
  cache = new StoreReadCache({
    ttlMs: 10_000,
    maxEntries: 100,
    maxBytes: 1_000_000,
  })
  mw = makeStoreReadCacheMiddleware(() => cache)
})

const flush = () => new Promise((r) => setImmediate(r))

/** Runs the middleware; on a miss the "route" answers with `body`. */
async function run(r: any, body: unknown, status = 200) {
  const out = res()
  let routed = false
  await mw(r, out, () => {
    routed = true
    out.status(status)
    out.json(body)
  })
  await flush() // the stored answer is sent after one counter check
  const served =
    out.sent !== undefined ? JSON.parse(out.sent) : (out.body as unknown)
  return { out, routed, served }
}

describe("store read cache middleware", () => {
  it("serves the second identical read from the cache", async () => {
    const first = await run(req(), { products: ["a1"] })
    expect(first.routed).toBe(true)
    expect(first.out.headers["x-ac-cache"]).toBe("miss")
    expect(first.out.headers["cache-control"]).toMatch(
      /^public, max-age=0, s-maxage=10$/
    )
    const second = await run(req(), { products: ["SHOULD NOT ROUTE"] })
    expect(second.routed).toBe(false)
    expect(second.out.headers["x-ac-cache"]).toBe("hit")
    expect(second.served).toEqual({ products: ["a1"] })
    expect(second.out.headers.vary).toContain("x-publishable-api-key")
  })

  it("never answers store B with store A's data", async () => {
    await run(req(), { products: ["only-in-A"] })
    const b = await run(storeB(), { products: ["only-in-B"] })
    expect(b.routed).toBe(true)
    expect(b.served).toEqual({ products: ["only-in-B"] })
    // And each store keeps its own entry.
    expect((await run(req(), null)).served).toEqual({ products: ["only-in-A"] })
    expect((await run(storeB(), null)).served).toEqual({
      products: ["only-in-B"],
    })
  })

  it("separates the same key bound to different channels", async () => {
    await run(req(), { products: ["sc_a"] })
    const moved = await run(
      req({
        publishable_key_context: { key: KEY_A, sales_channel_ids: ["sc_b"] },
      }),
      { products: ["sc_b"] }
    )
    expect(moved.routed).toBe(true)
    expect(moved.served).toEqual({ products: ["sc_b"] })
  })

  it("separates locales, regions and detail paths", async () => {
    await run(req(), { v: 1 })
    for (const r of [
      req({ locale: "de-DE" }),
      req({ originalUrl: "/store/products?limit=50&region_id=reg_de" }),
      req({
        path: "/store/products/prod_1",
        originalUrl: "/store/products/prod_1",
      }),
    ]) {
      expect((await run(r, { v: 2 })).routed).toBe(true)
    }
  })

  it.each([
    ["an Authorization header", { authorization: "Bearer x" }],
    ["a cookie", { cookie: "connect.sid=abc" }],
  ])("bypasses requests with %s and never stores them", async (_, headers) => {
    const a = await run(req({ headers }), { customer: "personal" })
    expect(a.routed).toBe(true)
    expect(a.out.headers["x-ac-cache"]).toBe("bypass")
    expect(a.out.headers["cache-control"]).toBe("private, no-store")
    const anon = await run(req(), { products: ["public"] })
    expect(anon.routed).toBe(true)
    expect(anon.served).toEqual({ products: ["public"] })
    expect(cache.size).toBe(1)
  })

  it("bypasses requests without a validated publishable key", async () => {
    const r = await run(req({ publishable_key_context: undefined }), {})
    expect(r.routed).toBe(true)
    expect(r.out.headers["x-ac-cache"]).toBe("bypass")
    expect(cache.size).toBe(0)
  })

  it("does not store non-200 responses", async () => {
    const r = await run(req(), { message: "nope" }, 404)
    expect(r.out.headers["cache-control"]).toBe("private, no-store")
    expect(cache.size).toBe(0)
    expect((await run(req(), { ok: 1 })).routed).toBe(true)
  })

  it("ignores non-GET requests and a disabled cache", async () => {
    expect(
      (await run(req({ method: "POST" }), {})).out.headers["x-ac-cache"]
    ).toBeUndefined()
    cache = new StoreReadCache({ ttlMs: 0, maxEntries: 1, maxBytes: 1 })
    await run(req(), { v: 1 })
    expect((await run(req(), { v: 2 })).served).toEqual({ v: 2 })
  })

  it("concurrent misses share one backend computation", async () => {
    const leader = res()
    let answer!: () => void
    const routed = new Promise<void>((r) => (answer = r))
    const p1 = mw(req(), leader, () => {
      routed.then(() => leader.json({ products: ["shared"] }))
    })
    const follower = res()
    let followerRouted = false
    const p2 = mw(req(), follower, () => {
      followerRouted = true
    })
    answer()
    await Promise.all([p1, p2])
    expect(followerRouted).toBe(false)
    expect(follower.headers["x-ac-cache"]).toBe("shared")
    expect(JSON.parse(follower.sent)).toEqual({ products: ["shared"] })
  })

  it("a follower computes its own answer when the leader fails", async () => {
    // Original order (M1): the client leaves while the leader is still inside
    // its counter check, before the leader could register anything.
    const leader = res()
    const p1 = mw(req(), leader, () => undefined)
    const follower = res()
    let followerRouted = false
    const p2 = mw(req(), follower, () => {
      followerRouted = true
    })
    leader.emit("close")
    await Promise.all([p1, p2])
    expect(followerRouted).toBe(true)
  })

  it("a follower is released when the leader closes after registering", async () => {
    const leader = res()
    await mw(req(), leader, () => undefined) // fill registered, no answer
    const follower = res()
    let followerRouted = false
    const p2 = mw(req(), follower, () => {
      followerRouted = true
    })
    await flush() // follower now waits
    leader.emit("close") // client went away before the route answered
    await p2
    expect(followerRouted).toBe(true)
    expect(follower.headers["cache-control"]).toBe("private, no-store")
  })

  it("a follower stops waiting after the cap and computes its own answer", async () => {
    cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 10,
      maxBytes: 100_000,
      followerWaitMs: 20,
    })
    mw = makeStoreReadCacheMiddleware(() => cache)
    await mw(req(), res(), () => undefined) // leader never answers or closes
    const follower = res()
    let followerRouted = false
    await mw(req(), follower, () => {
      followerRouted = true
    })
    expect(followerRouted).toBe(true)
  })

  it("does nothing for a client that already left during the counter check", async () => {
    const out = res()
    out.destroyed = true
    let routed = false
    await mw(req(), out, () => {
      routed = true
    })
    expect(routed).toBe(false)
    expect(cache.pending("anything")).toBeUndefined()
  })

  it("an invalidation during a fill keeps the old answer out", async () => {
    const out = res()
    await mw(req(), out, () => undefined)
    await cache.invalidate()
    out.json({ products: ["stale"] })
    await flush()
    expect(cache.size).toBe(0)
    // Lost the race: not marked public for a reverse proxy either.
    expect(out.headers["cache-control"]).toBe("private, no-store")
  })

  it("does not store an answer computed before a change seen later (L2)", async () => {
    const gens = new MemoryGenerationStore()
    cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 10,
      maxBytes: 100_000,
      generations: gens,
    })
    mw = makeStoreReadCacheMiddleware(() => cache)
    const out = res()
    await mw(req(), out, () => undefined) // fill starts, counter at 0
    gens.value++ // another process published something meanwhile
    out.json({ products: ["computed-before-the-change"] })
    await flush()
    expect(cache.size).toBe(0)
    expect(out.headers["cache-control"]).toBe("private, no-store")
    expect(out.body).toEqual({ products: ["computed-before-the-change"] })
  })

  it("is off while the shared counter cannot be read", async () => {
    let down = false
    const gens = {
      get: async () => {
        if (down) throw new Error("redis down")
        return "1"
      },
      bump: async () => undefined,
    }
    let t = 0
    cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 10,
      maxBytes: 100_000,
      generations: gens,
      now: () => t,
    })
    mw = makeStoreReadCacheMiddleware(() => cache)
    await run(req(), { v: 1 })
    expect((await run(req(), { v: 2 })).out.headers["x-ac-cache"]).toBe("hit")
    down = true
    t += 1_000 // next counter check
    const a = await run(req(), { v: 3 })
    expect(a.routed).toBe(true)
    expect(a.out.headers["x-ac-cache"]).toBe("bypass")
    expect(a.out.headers["cache-control"]).toBe("private, no-store")
    expect(cache.size).toBe(0)
    // Never stores while down, even for a fill that finishes later.
    const b = await run(req(), { v: 4 })
    expect(b.routed).toBe(true)
    expect(cache.size).toBe(0)
    down = false
    t += 1_000
    const c = await run(req(), { v: 5 })
    expect(c.out.headers["x-ac-cache"]).toBe("miss")
    expect((await run(req(), { v: 6 })).out.headers["x-ac-cache"]).toBe("hit")
  })

  it("is off in this process when an invalidation cannot reach the others", async () => {
    cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 10,
      maxBytes: 100_000,
      generations: {
        get: async () => "1",
        bump: async () => {
          throw new Error("redis down")
        },
      },
    })
    mw = makeStoreReadCacheMiddleware(() => cache)
    await run(req(), { v: 1 })
    await expect(cache.invalidate()).rejects.toThrow("redis down")
    expect(cache.usable).toBe(false)
    expect(cache.size).toBe(0)
    const r = await run(req(), { v: 2 })
    expect(r.out.headers["x-ac-cache"]).toBe("bypass")
  })
})

describe("invalidation subscriber", () => {
  afterEach(() => setStoreReadCacheForTests(null))

  it("listens to publish, price and stock events", () => {
    const events = subscriberConfig.event as string[]
    for (const e of [
      "product.updated",
      "product.deleted",
      "product-variant.updated",
      "price-list.prices_added",
      "price-list.prices_updated",
      "price-list.prices_removed",
      "inventory-level.updated",
      "reservation-item.created",
      "sales-channel.updated",
      "tax-rate.updated",
      "tax-region.updated",
      "store.updated",
    ]) {
      expect(events).toContain(e)
    }
  })

  it("clears the process cache and bumps the shared counter", async () => {
    const gens = new MemoryGenerationStore()
    const c = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 10,
      maxBytes: 10_000,
      generations: gens,
    })
    setStoreReadCacheForTests(c)
    expect(storeReadCache()).toBe(c)
    c.set("k", "{}", c.generation())
    await storeReadCacheInvalidate({
      event: { name: "product.updated", data: { id: "prod_1" } },
      container: { resolve: () => ({ warn: () => undefined }) },
    } as any)
    expect(c.size).toBe(0)
    expect(gens.value).toBe(1)
  })

  it("never throws when the shared counter is down", async () => {
    const warn = jest.fn()
    setStoreReadCacheForTests(
      new StoreReadCache({
        ttlMs: 10_000,
        maxEntries: 10,
        maxBytes: 10_000,
        generations: {
          get: () => Promise.reject(new Error("down")),
          bump: () => Promise.reject(new Error("down")),
        },
      })
    )
    await expect(
      storeReadCacheInvalidate({
        event: { name: "product.updated", data: {} },
        container: { resolve: () => ({ warn }) },
      } as any)
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe("supplier ids never reach the cache (IR-W2-211 High)", () => {
  const raw = {
    products: [
      {
        handle: "mug",
        external_id: "acme-feed:SUP-77",
        metadata: { ac_import: { source: "acme-feed" }, brand: "Mug Co" },
        variants: [{ metadata: { ac_external_id: "SUP-77-M" } }],
      },
    ],
  }
  const LEAK = /external_id|ac_import|ac_external_id|acme-feed|SUP-77/

  it("a repeat anonymous read replays a filtered body, as the first answer is filtered", async () => {
    const first = await run(req(), raw)
    const second = await run(req(), raw)
    expect(second.routed).toBe(false) // served from the cache
    expect(JSON.stringify(first.out.body)).not.toMatch(LEAK)
    expect(JSON.stringify(second.served)).not.toMatch(LEAK)
    expect(second.served.products[0].metadata).toEqual({ brand: "Mug Co" })
  })
})
