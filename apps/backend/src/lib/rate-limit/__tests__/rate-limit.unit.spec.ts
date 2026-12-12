import {
  checkLimit,
  clientIp,
  clientIpKey,
  createLimiter,
  hashedKey,
  ipRateKey,
  MemoryRateLimitStore,
  rateLimit,
  RateLimiter,
  RedisRateLimitStore,
  trustedProxyHops,
  type LimiterOptions,
  type RateLimitStore,
} from ".."
import { INCREMENT_SCRIPT } from "../limiter"

const opts = (over: Partial<LimiterOptions> = {}) => ({
  name: "test_limiter",
  limit: 2,
  windowSeconds: 60,
  failMode: "open" as const,
  ...over,
})

const broken: RateLimitStore = {
  increment: async () => {
    throw new Error("ECONNREFUSED")
  },
}

describe("fixed window", () => {
  it("allows `limit` hits per key and window, then refuses with Retry-After", async () => {
    let now = 0
    const store = new MemoryRateLimitStore(() => now)
    const l = new RateLimiter(store, opts(), "t")
    const r = [await l.hit("a"), await l.hit("a"), await l.hit("a")]
    expect(r.map((x) => x.allowed)).toEqual([true, true, false])
    expect(r[2].retryAfterSeconds).toBe(60)
    expect((await l.hit("b")).allowed).toBe(true)
    now = 59_500
    const late = await l.hit("a")
    expect(late.allowed).toBe(false)
    expect(late.retryAfterSeconds).toBe(1)
    now = 60_000
    expect((await l.hit("a")).allowed).toBe(true)
  })

  it("rejects bad options", () => {
    const s = new MemoryRateLimitStore()
    expect(() => new RateLimiter(s, opts({ name: "Bad Name" }))).toThrow()
    expect(() => new RateLimiter(s, opts({ limit: 0 }))).toThrow()
    expect(() => new RateLimiter(s, opts({ windowSeconds: 0.5 }))).toThrow()
  })

  it("stores identifiers hashed, never in clear", () => {
    const k = hashedKey("ac:rl", "status_fail_ip", "203.0.113.7")
    expect(k).toMatch(/^ac:rl:status_fail_ip:[0-9a-f]{32}$/)
    expect(k).not.toContain("203.0.113.7")
  })
})

describe("Redis store", () => {
  it("runs the atomic INCR + PEXPIRE script with the hashed key", async () => {
    const calls: unknown[][] = []
    const store = new RedisRateLimitStore(async () => ({
      eval: async (...args: unknown[]) => {
        calls.push(args)
        return [3, 41_000]
      },
    }))
    const l = new RateLimiter(store, opts(), "p")
    const r = await l.hit("cart_X")
    expect(calls[0][0]).toBe(INCREMENT_SCRIPT)
    expect(calls[0][1]).toBe(1)
    expect(String(calls[0][2])).toMatch(/^p:test_limiter:[0-9a-f]{32}$/)
    expect(calls[0][3]).toBe(60_000)
    expect(r).toEqual({ allowed: false, count: 3, retryAfterSeconds: 41 })
  })

  it("treats an odd reply as a store failure", async () => {
    const store = new RedisRateLimitStore(async () => ({
      eval: async () => null,
    }))
    const l = createLimiter(opts({ failMode: "closed" }), store)
    expect(await checkLimit(l, "x")).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    })
  })
})

describe("fail modes", () => {
  it("open: allows and warns without the identifier", async () => {
    const warn = jest.fn()
    const l = createLimiter(opts({ failMode: "open" }), broken)
    expect(await checkLimit(l, "198.51.100.9", { warn })).toEqual({
      allowed: true,
      degraded: true,
    })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain("rate_limit.unavailable")
    expect(warn.mock.calls[0][0]).toContain("fail_mode=open")
    expect(warn.mock.calls[0][0]).not.toContain("198.51.100.9")
  })

  it("closed: refuses for one window", async () => {
    const l = createLimiter(opts({ failMode: "closed" }), broken)
    expect(await checkLimit(l, "x", { warn: () => undefined })).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    })
  })
})

describe("client IP", () => {
  const req = (peer: string, xff?: string) => ({
    socket: { remoteAddress: peer },
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
  })

  it("0 hops: the TCP peer; a spoofed X-Forwarded-For is ignored", () => {
    expect(clientIp(req("::ffff:10.0.0.5", "1.2.3.4"), 0)).toBe("10.0.0.5")
    expect(clientIp(req("2001:DB8::1"), 0)).toBe("2001:db8::1")
  })

  it("1 hop (Caddy): the address Caddy appended", () => {
    expect(clientIp(req("10.0.0.2", "203.0.113.7"), 1)).toBe("203.0.113.7")
    expect(clientIp(req("10.0.0.2", "6.6.6.6, 203.0.113.7"), 1)).toBe(
      "203.0.113.7"
    )
  })

  it("2 hops, short or junk headers fall back to the peer", () => {
    expect(clientIp(req("10.0.0.2", "6.6.6.6, 203.0.113.7, 10.0.0.3"), 2)).toBe(
      "203.0.113.7"
    )
    expect(clientIp(req("10.0.0.2", "203.0.113.7"), 2)).toBe("10.0.0.2")
    expect(clientIp(req("10.0.0.2", "not-an-ip"), 1)).toBe("10.0.0.2")
    expect(clientIp(req("10.0.0.2", "[2001:db8::2]:443"), 1)).toBe(
      "2001:db8::2"
    )
    expect(clientIp(req("10.0.0.2", "198.51.100.1:5555"), 1)).toBe(
      "198.51.100.1"
    )
  })

  it("TRUSTED_PROXY_HOPS is a small non-negative integer, else 0", () => {
    expect(trustedProxyHops({})).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "1" })).toBe(1)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "-1" })).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "x" })).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "9" })).toBe(0)
  })
})

describe("per-IP rate-limit key (R-028)", () => {
  it("IPv6 counts by its /64 prefix, whatever the spelling", () => {
    const k = "2001:db8:1:2::/64"
    for (const ip of [
      "2001:db8:1:2::1",
      "2001:db8:1:2:ffff:ffff:ffff:ffff",
      "2001:0db8:0001:0002:0000:0000:0000:0009",
      "2001:DB8:1:2:a:b:c:d",
      "2001:db8:1:2::1.2.3.4",
    ]) {
      expect(ipRateKey(ip)).toBe(k)
    }
    expect(ipRateKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64")
    expect(ipRateKey("::1")).toBe("0:0:0:0::/64")
    expect(ipRateKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64")
    expect(ipRateKey("2001:db8::")).toBe("2001:db8:0:0::/64")
  })

  it("IPv4, unknown and junk stay unchanged", () => {
    expect(ipRateKey("203.0.113.7")).toBe("203.0.113.7")
    expect(ipRateKey("203.0.113.8")).toBe("203.0.113.8")
    expect(ipRateKey("unknown")).toBe("unknown")
    expect(ipRateKey("1:2:3")).toBe("1:2:3")
  })

  it("clientIpKey applies it to the resolved client address", () => {
    const req = (peer: string, xff?: string) => ({
      socket: { remoteAddress: peer },
      headers: xff === undefined ? {} : { "x-forwarded-for": xff },
    })
    expect(clientIpKey(req("2001:db8:1:2::5"), 0)).toBe("2001:db8:1:2::/64")
    expect(clientIpKey(req("::ffff:10.0.0.5"), 0)).toBe("10.0.0.5")
    expect(clientIpKey(req("10.0.0.2", "[2001:db8:9:9::2]:443"), 1)).toBe(
      "2001:db8:9:9::/64"
    )
    expect(clientIpKey(req("10.0.0.2", "203.0.113.7"), 1)).toBe("203.0.113.7")
  })

  it("two addresses in one /64 share a budget; another /64 does not", async () => {
    const l = new RateLimiter(new MemoryRateLimitStore(), opts(), "t")
    expect((await l.hit(ipRateKey("2001:db8:1:2::1"))).allowed).toBe(true)
    expect((await l.hit(ipRateKey("2001:db8:1:2::2"))).allowed).toBe(true)
    expect((await l.hit(ipRateKey("2001:db8:1:2::3"))).allowed).toBe(false)
    expect((await l.hit(ipRateKey("2001:db8:1:3::1"))).allowed).toBe(true)
  })
})

describe("rateLimit middleware", () => {
  function res() {
    const r: any = { headers: {} as Record<string, string> }
    r.setHeader = (k: string, v: string) => (r.headers[k] = v)
    r.status = (c: number) => ((r.code = c), r)
    r.json = (b: unknown) => ((r.body = b), r)
    return r
  }

  it("429 with Retry-After and no request data; null key skips", async () => {
    const mw = rateLimit({
      name: "import_ip",
      limit: 1,
      failMode: "closed",
      key: (req: any) => req.headers["x-test-key"] ?? null,
      store: new MemoryRateLimitStore(),
    })
    const next = jest.fn()
    const req: any = { headers: { "x-test-key": "k1" }, scope: undefined }
    await mw(req, res(), next)
    expect(next).toHaveBeenCalledTimes(1)
    const r = res()
    await mw(req, r, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(r.code).toBe(429)
    expect(r.headers["Retry-After"]).toBe("60")
    expect(r.body).toEqual({
      code: "rate_limited",
      message: "Too many requests",
    })
    await mw({ headers: {} } as any, res(), next)
    expect(next).toHaveBeenCalledTimes(2)
  })

  it("isOver reads the counter without counting a hit", async () => {
    const limiter = new RateLimiter(new MemoryRateLimitStore(), {
      name: "peek_t",
      limit: 2,
      windowSeconds: 60,
      failMode: "closed",
    })
    expect((await limiter.isOver("x")).over).toBe(false)
    await limiter.hit("x")
    expect((await limiter.isOver("x")).over).toBe(false)
    await limiter.hit("x")
    expect((await limiter.isOver("x")).over).toBe(true)
    expect((await limiter.isOver("y")).over).toBe(false)
  })
})
