import { EventEmitter } from "node:events"
import { makeStoreReadCacheMiddleware } from "../store-read-cache"
import { StoreReadCache } from "../../../lib/store-read-cache"

/** B139-06: two stores read the same URL at the same time. */
const KEY_A = "pk_" + "a".repeat(24)
const KEY_B = "pk_" + "b".repeat(24)
const res = () => {
  const r: any = new EventEmitter()
  r.statusCode = 200
  r.headers = {} as Record<string, string>
  r.status = (c: number) => ((r.statusCode = c), r)
  r.setHeader = (k: string, v: string) => (r.headers[k.toLowerCase()] = v)
  r.json = (b: unknown) => ((r.body = b), r)
  r.send = (b: string) => ((r.sent = b), r)
  return r
}
const req = (key: string, sc: string): any => ({
  method: "GET",
  path: "/store/products",
  originalUrl: "/store/products?limit=20",
  headers: {},
  publishable_key_context: { key, sales_channel_ids: [sc] },
  locale: "nl-NL",
})
const flush = () => new Promise((r) => setImmediate(r))

describe("store read cache, two stores at once", () => {
  it("never mixes answers when fills overlap, and coalesces only within a store", async () => {
    const cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 100,
      maxBytes: 1_000_000,
    })
    const mw = makeStoreReadCacheMiddleware(() => cache)
    const releases: Record<string, () => void> = {}
    const routed: string[] = []
    const call = (key: string, sc: string, label: string) => {
      const out = res()
      const done = mw(req(key, sc), out, () => {
        routed.push(label)
        // the route answers later, so the two fills are in flight together
        releases[label] = () => out.json({ store: sc, label })
      })
      return { out, done }
    }
    const a1 = call(KEY_A, "sc_a", "a1")
    const b1 = call(KEY_B, "sc_b", "b1")
    const a2 = call(KEY_A, "sc_a", "a2") // follower of a1
    await flush()
    expect(routed.sort()).toEqual(["a1", "b1"]) // a2 waits, b1 is not its leader
    releases.b1()
    releases.a1()
    await Promise.all([a1.done, b1.done, a2.done])
    await flush()
    const body = (o: any) => JSON.parse(o.sent ?? JSON.stringify(o.body))
    expect(body(a1.out).store).toBe("sc_a")
    expect(body(b1.out).store).toBe("sc_b")
    expect(body(a2.out).store).toBe("sc_a")
  })

  it("an invalidation during one store's fill drops that fill, not a later read of the other store", async () => {
    const cache = new StoreReadCache({
      ttlMs: 10_000,
      maxEntries: 100,
      maxBytes: 1_000_000,
    })
    const mw = makeStoreReadCacheMiddleware(() => cache)
    let release!: () => void
    const outA = res()
    const pending = mw(req(KEY_A, "sc_a"), outA, () => {
      release = () => outA.json({ store: "sc_a" })
    })
    await flush()
    cache.clear() // a store event clears every entry
    release()
    await pending
    await flush()
    expect(outA.headers["cache-control"]).toBe("private, no-store")
    const outB = res()
    let routedB = false
    await mw(req(KEY_B, "sc_b"), outB, () => {
      routedB = true
      outB.json({ store: "sc_b" })
    })
    await flush()
    expect(routedB).toBe(true)
    const outA2 = res()
    let routedA2 = false
    await mw(req(KEY_A, "sc_a"), outA2, () => {
      routedA2 = true
      outA2.json({ store: "sc_a" })
    })
    expect(routedA2).toBe(true) // the dropped fill left nothing behind
  })
})
