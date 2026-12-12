import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Security review S3-03: the storefront server forwards the customer's IP to
// the backend's rate-limited routes as a single X-Forwarded-For entry.
const incoming = { xff: null as string | null, throws: false }
vi.mock("next/headers", () => ({
  headers: async () => {
    if (incoming.throws) throw new Error("outside a request")
    return new Headers(
      incoming.xff === null ? {} : { "x-forwarded-for": incoming.xff }
    )
  },
}))

const { forwardedClientIp, storeFetch, trustedProxyHops } =
  await import("@/lib/medusa/client")

describe("forwardedClientIp", () => {
  it("takes the entry our trusted proxy appended", () => {
    expect(forwardedClientIp("203.0.113.7", 1)).toBe("203.0.113.7")
    expect(forwardedClientIp("6.6.6.6, 203.0.113.7", 1)).toBe("203.0.113.7")
    expect(forwardedClientIp("6.6.6.6, 203.0.113.7, 10.0.0.3", 2)).toBe(
      "203.0.113.7"
    )
    expect(forwardedClientIp("[2001:DB8::2]:443", 1)).toBe("2001:db8::2")
    expect(forwardedClientIp("198.51.100.1:5555", 1)).toBe("198.51.100.1")
  })

  it("nothing when untrusted, short or junk", () => {
    expect(forwardedClientIp("203.0.113.7", 0)).toBeNull()
    expect(forwardedClientIp("203.0.113.7", 2)).toBeNull()
    expect(forwardedClientIp("not-an-ip", 1)).toBeNull()
    expect(forwardedClientIp("1.2.3.4, evil\r\nx: y", 1)).toBeNull()
    expect(forwardedClientIp(null, 1)).toBeNull()
  })

  it("TRUSTED_PROXY_HOPS is a small non-negative integer, else 0", () => {
    expect(trustedProxyHops({})).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "1" })).toBe(1)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "-1" })).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "9" })).toBe(0)
  })
})

describe("storeFetch forwards the client IP", () => {
  const sent: Headers[] = []
  const previous = process.env.TRUSTED_PROXY_HOPS

  beforeEach(() => {
    sent.length = 0
    incoming.xff = null
    incoming.throws = false
    process.env.TRUSTED_PROXY_HOPS = "1"
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(new Headers(init.headers as Record<string, string>))
        return new Response("{}", { status: 200 })
      })
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    if (previous === undefined) delete process.env.TRUSTED_PROXY_HOPS
    else process.env.TRUSTED_PROXY_HOPS = previous
  })

  it("sets a single entry on rate-limited routes, overwriting client values", async () => {
    incoming.xff = "6.6.6.6, 203.0.113.7"
    await storeFetch("/store/ac/orders/ref/status", {
      headers: { "X-Forwarded-For": "9.9.9.9" },
    })
    expect(sent[0].get("x-forwarded-for")).toBe("203.0.113.7")
  })

  it("forwards on every cart route the backend limits per IP (AG-015-38)", async () => {
    incoming.xff = "203.0.113.8"
    for (const path of [
      "/store/carts",
      "/store/carts?fields=id",
      "/store/carts/cart_1",
      "/store/carts/cart_1/line-items",
      "/store/carts/cart_1/promotions",
    ])
      await storeFetch(path, { method: "POST" })
    expect(sent).toHaveLength(5)
    for (const h of sent) expect(h.get("x-forwarded-for")).toBe("203.0.113.8")
    sent.length = 0
    await storeFetch("/store/cartsx", { method: "POST" })
    expect(sent[0].get("x-forwarded-for")).toBeNull()
  })

  it("other routes, no trusted hop, junk or no request: no X-Forwarded-For at all", async () => {
    incoming.xff = "203.0.113.7"
    await storeFetch("/store/products", {
      headers: { "x-forwarded-for": "9.9.9.9" },
    })
    process.env.TRUSTED_PROXY_HOPS = "0"
    await storeFetch("/store/ac/checkout/cart_1/start", { method: "POST" })
    process.env.TRUSTED_PROXY_HOPS = "1"
    incoming.xff = "junk"
    await storeFetch("/store/ac/checkout/cart_1/start", { method: "POST" })
    incoming.throws = true
    await storeFetch("/store/ac/checkout/cart_1/start", { method: "POST" })
    expect(sent).toHaveLength(4)
    for (const h of sent) expect(h.get("x-forwarded-for")).toBeNull()
  })
})

describe("storeFetch on a 5xx answer (F-04)", () => {
  afterEach(() => vi.unstubAllGlobals())
  const answer = (body: string, status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status }))
    )

  it("raises BackendUnavailableError carrying the body's code", async () => {
    answer(JSON.stringify({ code: "payment_unavailable", message: "x" }), 503)
    await expect(
      storeFetch("/store/ac/checkout/cart_1/start", { method: "POST" })
    ).rejects.toMatchObject({
      name: "BackendUnavailableError",
      code: "payment_unavailable",
      cause: 503,
    })
  })

  it("without a JSON code the error has none", async () => {
    answer("<html>bad gateway</html>", 502)
    await expect(storeFetch("/store/products")).rejects.toMatchObject({
      code: null,
      cause: 502,
    })
  })

  it("an error answer below 500 still returns its code", async () => {
    answer(JSON.stringify({ code: "rate_limited" }), 429)
    expect(await storeFetch("/store/products")).toEqual({
      ok: false,
      status: 429,
      data: null,
      code: "rate_limited",
    })
  })
})
