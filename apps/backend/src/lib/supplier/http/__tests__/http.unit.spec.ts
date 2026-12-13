import { EventEmitter } from "node:events"
import { ConnectorError, type SafeLogger } from "../../contract"
import {
  checkTarget,
  createSafeHttpClient,
  isBlockedAddress,
  jsonDepth,
  parseHostList,
  parseJsonSafe,
  parseRetryAfter,
  pinnedLookup,
  resolvePinned,
  SupplierRateLimiter,
  expectContentType,
} from ".."
import { SupplierTestServer } from "../../../../../integration-tests/fixtures/supplier-server"

const TEST_ENV = { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" }
const RL = { requests_per_minute: 600, max_concurrent: 4 }

function recordingLogger() {
  const lines: string[] = []
  const logger: SafeLogger = {
    info: (code, fields) => lines.push(JSON.stringify({ code, ...fields })),
    warn: (code, fields) => lines.push(JSON.stringify({ code, ...fields })),
  }
  return { lines, logger }
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return "ok"
  } catch (e) {
    if (e instanceof ConnectorError) return e.code
    throw e
  }
}

describe("IP classification (SSRF guard)", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::1",
    "::",
    "fd00::1",
    "fc00::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2002:a00:1::1",
    "2001::1",
    "not-an-ip",
  ])("blocks %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true)
  })

  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "1.1.1.1",
    "2606:4700:4700::1111",
    "2a00:1450:4001::1",
  ])("allows public %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(false)
  })
})

describe("target checks", () => {
  const env = {
    SUPPLIER_API_HOSTS: "api.example.test, FEEDS.example.test,bad host",
    SUPPLIER_FEED_HOSTS: "feeds.example.test",
  }

  it("parses host lists strictly", () => {
    expect(parseHostList(env.SUPPLIER_API_HOSTS)).toEqual([
      "api.example.test",
      "feeds.example.test",
    ])
    expect(parseHostList(undefined)).toEqual([])
  })

  it("accepts allow-listed https hosts per list", () => {
    expect(
      checkTarget("https://api.example.test/v1?a=1", "api", env).url.hostname
    ).toBe("api.example.test")
    expect(() =>
      checkTarget("https://api.example.test/x", "feed", env)
    ).toThrow(/not in SUPPLIER_FEED_HOSTS/)
  })

  it.each([
    ["http://api.example.test/", "host_not_allowed"],
    ["https://api.example.test:8443/", "host_not_allowed"],
    ["https://evil.example.test/", "host_not_allowed"],
    ["https://169.254.169.254/latest/meta-data", "host_not_allowed"],
    ["https://user:pw@api.example.test/", "config_invalid"],
    ["file:///etc/passwd", "host_not_allowed"],
    ["not a url", "config_invalid"],
    ["http://127.0.0.1:9000/", "host_not_allowed"],
  ])("rejects %s", (url, code) => {
    let got = "none"
    try {
      checkTarget(url, "api", env)
    } catch (e) {
      got = (e as ConnectorError).code
      expect((e as Error).message).not.toContain("meta-data")
      expect((e as Error).message).not.toContain("pw")
    }
    expect(got).toBe(code)
  })

  it("allows http://127.0.0.1:<port> only in test mode with the flag", () => {
    expect(checkTarget("http://127.0.0.1:9000/", "api", TEST_ENV).local).toBe(
      true
    )
    expect(() =>
      checkTarget("http://127.0.0.1:9000/", "api", {
        NODE_ENV: "production",
        SUPPLIER_TEST_ALLOW_LOCALHOST: "1",
      })
    ).toThrow()
    expect(() =>
      checkTarget("http://127.0.0.1:9000/", "api", { NODE_ENV: "test" })
    ).toThrow()
    expect(() =>
      checkTarget("http://localhost:9000/", "api", TEST_ENV)
    ).toThrow()
  })
})

describe("DNS resolution and pinning", () => {
  it("rejects a name resolving to a private address", async () => {
    expect(
      await codeOf(
        resolvePinned("api.example.test", async () => [
          { address: "10.0.0.5", family: 4 },
        ])
      )
    ).toBe("host_not_allowed")
  })

  it("rejects a mixed answer (public + private): rebinding setup", async () => {
    const r = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]
    expect(await codeOf(resolvePinned("api.example.test", r))).toBe(
      "host_not_allowed"
    )
  })

  it("rejects IPv6 ULA and IPv4-mapped answers and metadata literals", async () => {
    expect(
      await codeOf(
        resolvePinned("x", async () => [{ address: "fd12::1", family: 6 }])
      )
    ).toBe("host_not_allowed")
    expect(
      await codeOf(
        resolvePinned("x", async () => [
          { address: "::ffff:169.254.169.254", family: 6 },
        ])
      )
    ).toBe("host_not_allowed")
    expect(await codeOf(resolvePinned("169.254.169.254", async () => []))).toBe(
      "host_not_allowed"
    )
  })

  it("maps resolution failures and empty answers to unavailable", async () => {
    expect(
      await codeOf(
        resolvePinned("x", async () => {
          throw new Error("ENOTFOUND")
        })
      )
    ).toBe("unavailable")
    expect(await codeOf(resolvePinned("x", async () => []))).toBe("unavailable")
  })

  it("pinned lookup always answers with the checked address", () => {
    const lookup = pinnedLookup({ address: "93.184.216.34", family: 4 }) as any
    const single = jest.fn()
    lookup("rebound.example.test", {}, single)
    expect(single).toHaveBeenCalledWith(null, "93.184.216.34", 4)
    const all = jest.fn()
    lookup("rebound.example.test", { all: true }, all)
    expect(all).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ])
    const cbOnly = jest.fn()
    lookup("x", cbOnly)
    expect(cbOnly).toHaveBeenCalledWith(null, "93.184.216.34", 4)
  })

  it("DNS rebinding simulation: resolver is asked once per request and the socket uses that answer", async () => {
    let calls = 0
    const resolve = async () => {
      calls++
      // First answer public, every later answer private (a rebinding resolver).
      return [
        { address: calls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 },
      ]
    }
    let seenLookup: any
    const fakeHttps = ((options: any, cb: any) => {
      seenLookup = options.lookup
      const req = new EventEmitter() as any
      req.end = () => {
        const res = new EventEmitter() as any
        res.statusCode = 200
        res.headers = { "content-type": "application/json" }
        res.destroy = () => {}
        cb(res)
        res.emit("data", Buffer.from("[]"))
        res.emit("end")
      }
      req.destroy = () => {}
      return req
    }) as any
    const client = createSafeHttpClient({
      supplierId: "rebind",
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      resolve,
      transport: { https: fakeHttps, http: fakeHttps },
    })
    const res = await client.get({ url: "https://api.example.test/v1" }, "api")
    expect(res.status).toBe(200)
    expect(calls).toBe(1)
    const cb = jest.fn()
    seenLookup("api.example.test", {}, cb)
    expect(cb).toHaveBeenCalledWith(null, "93.184.216.34", 4)
    // The next request resolves again and the private answer is refused.
    expect(
      await codeOf(client.get({ url: "https://api.example.test/v1" }, "api"))
    ).toBe("host_not_allowed")
  })
})

describe("helpers", () => {
  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("7", 0)).toBe(7)
    expect(parseRetryAfter(undefined, 0)).toBeUndefined()
    expect(parseRetryAfter("soon", 0)).toBeUndefined()
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 0)).toBe(10)
    expect(parseRetryAfter(new Date(0).toUTCString(), 10_000)).toBe(0)
  })

  it("measures JSON depth outside strings", () => {
    expect(jsonDepth('{"a":[1,{"b":"[[[["}]}')).toBe(3)
    expect(jsonDepth('"\\"["')).toBe(0)
    expect(() => parseJsonSafe("[".repeat(33) + "]".repeat(33))).toThrow(
      /deeper/
    )
    expect(parseJsonSafe("[".repeat(32) + "]".repeat(32))).toBeDefined()
    expect(() => parseJsonSafe("{", "parse_error")).toThrow(ConnectorError)
    expect((parseJsonSafe('{"__proto__":{"x":1}}') as any).x).toBeUndefined()
  })

  it("checks content types", () => {
    const res = (t?: string) => ({
      status: 200,
      headers: (t ? { "content-type": t } : {}) as Record<string, string>,
      body: "",
      url: "",
    })
    expect(() =>
      expectContentType(res("application/json; charset=utf-8"), "json")
    ).not.toThrow()
    expect(() =>
      expectContentType(res("application/vnd.api+json"), "json")
    ).not.toThrow()
    expect(() => expectContentType(res("text/csv"), "csv")).not.toThrow()
    expect(() => expectContentType(res("text/html"), "json")).toThrow(
      ConnectorError
    )
    expect(() => expectContentType(res(), "csv")).toThrow(ConnectorError)
  })
})

describe("rate limiter", () => {
  it("spends a burst, then waits for refill", async () => {
    let t = 0
    const sleeps: number[] = []
    const limiter = new SupplierRateLimiter(
      { requests_per_minute: 60, max_concurrent: 1 },
      () => t,
      async (ms) => {
        sleeps.push(ms)
        t += ms
      }
    )
    for (let i = 0; i < 6; i++) (await limiter.acquire())()
    expect(limiter.capacity).toBe(5)
    expect(sleeps).toEqual([1000])
  })

  it("caps concurrency", async () => {
    const limiter = new SupplierRateLimiter({
      requests_per_minute: 600,
      max_concurrent: 1,
    })
    const r1 = await limiter.acquire()
    let second = false
    const p = limiter.acquire().then((r) => {
      second = true
      r()
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(second).toBe(false)
    r1()
    r1() // idempotent release
    await p
    expect(second).toBe(true)
  })

  it("releases the slot when waiting is aborted", async () => {
    const limiter = new SupplierRateLimiter(
      { requests_per_minute: 1, max_concurrent: 1 },
      () => 0,
      async () => {
        throw new Error("aborted")
      }
    )
    ;(await limiter.acquire())()
    await expect(limiter.acquire()).rejects.toThrow("aborted")
    // The slot was released: a limiter with tokens could still be acquired.
    expect((limiter as any).active).toBe(0)
  })
})

describe("safe HTTP client against the controlled supplier server", () => {
  const server = new SupplierTestServer()
  let base: string
  const sleeps: number[] = []
  const client = (
    extra: Partial<Parameters<typeof createSafeHttpClient>[0]> = {}
  ) =>
    createSafeHttpClient({
      supplierId: `t-${Math.random()}`,
      rateLimit: RL,
      env: TEST_ENV,
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0.5,
      ...extra,
    })

  beforeAll(async () => {
    base = await server.start()
  })
  afterAll(() => server.stop())
  beforeEach(() => {
    server.reset()
    sleeps.length = 0
  })

  it("fetches JSON", async () => {
    const res = await client().get({ url: `${base}/v1/products?page=1` }, "api")
    expect(res.status).toBe(200)
    expect((JSON.parse(res.body) as any).data).toHaveLength(2)
  })

  it.each(["api", "feed"] as const)(
    "limits %s requests to the supplier's own hosts",
    async (list) => {
      const c = client({
        env: {
          SUPPLIER_API_HOSTS: "a.example.test,b.example.test",
          SUPPLIER_FEED_HOSTS: "a.example.test,b.example.test",
        },
        supplierHosts: { api: ["a.example.test"], feed: ["a.example.test"] },
        resolve: async () => [{ address: "10.0.0.5", family: 4 }],
      })
      const error = await c
        .get({ url: "https://b.example.test/x" }, list)
        .catch((e) => e)
      expect(error).toBeInstanceOf(ConnectorError)
      expect(error.message).toContain("b.example.test")
      expect(error.message).not.toContain("private")
      expect(error.code).toBe("host_not_allowed")
    }
  )

  it("maps 401 to auth_failed without retrying", async () => {
    server.mode = "unauthorized"
    expect(
      await codeOf(client().get({ url: `${base}/v1/products` }, "api"))
    ).toBe("auth_failed")
    expect(server.requests).toHaveLength(1)
  })

  it("retries 429 honouring Retry-After, then succeeds", async () => {
    server.mode = "rate_limited"
    server.failTimes = 2
    server.retryAfter = "3"
    const res = await client().get({ url: `${base}/v1/products` }, "api")
    expect(res.status).toBe(200)
    expect(sleeps).toEqual([3000, 3000])
  })

  it("gives up on Retry-After above 300 s", async () => {
    server.mode = "rate_limited"
    server.retryAfter = "301"
    const e = await client()
      .get({ url: `${base}/v1/products` }, "api")
      .catch((x) => x)
    expect(e.code).toBe("rate_limited")
    expect(e.retry_after_s).toBe(301)
    expect(sleeps).toEqual([])
  })

  it("retries 5xx with full-jitter exponential backoff, max 3 retries", async () => {
    server.mode = "server_error"
    expect(
      await codeOf(client().get({ url: `${base}/v1/products` }, "api"))
    ).toBe("unavailable")
    expect(server.requests).toHaveLength(4)
    expect(sleeps).toEqual([500, 1000, 2000])
  })

  it("times out a slow response", async () => {
    server.mode = "slow"
    server.slowMs = 500
    server.failTimes = 10
    expect(
      await codeOf(
        client().get({ url: `${base}/v1/products`, timeout_ms: 100 }, "api")
      )
    ).toBe("timeout")
  })

  it("times out the connect phase", async () => {
    const hang = ((_o: any) => {
      const req = new EventEmitter() as any
      req.end = () => {}
      req.destroy = () => {}
      return req
    }) as any
    const c = client({
      transport: { https: hang, http: hang },
      connectTimeoutMs: 20,
    })
    expect(await codeOf(c.get({ url: `${base}/v1/products` }, "api"))).toBe(
      "timeout"
    )
  })

  it("cuts off an oversized body", async () => {
    server.mode = "oversized"
    expect(
      await codeOf(
        client().get(
          { url: `${base}/v1/products`, max_bytes: 1024 * 1024 },
          "api"
        )
      )
    ).toBe("too_large")
  })

  it("follows a same-host redirect", async () => {
    server.mode = "redirect_same_host"
    const res = await client().get({ url: `${base}/v1/products` }, "api")
    expect(res.status).toBe(200)
    expect(res.url).toContain("redirected=1")
  })

  it("blocks a redirect to another host", async () => {
    server.mode = "redirect_other_host"
    expect(
      await codeOf(client().get({ url: `${base}/v1/products` }, "api"))
    ).toBe("redirect_blocked")
    expect(server.requests).toHaveLength(1)
  })

  it("stops after 3 redirects", async () => {
    server.mode = "redirect_loop"
    expect(
      await codeOf(client().get({ url: `${base}/v1/products` }, "api"))
    ).toBe("redirect_blocked")
    expect(server.requests).toHaveLength(4)
  })

  it("reports a refused connection as unavailable", async () => {
    const dead = new SupplierTestServer()
    const url = await dead.start()
    await dead.stop()
    expect(
      await codeOf(client().get({ url: `${url}/v1/products` }, "api"))
    ).toBe("unavailable")
  })

  it("rejects non-GET, reserved and injected headers before any request", async () => {
    const c = client()
    expect(
      await codeOf(c.get({ url: `${base}/v1`, method: "POST" as any }, "api"))
    ).toBe("config_invalid")
    expect(
      await codeOf(c.get({ url: `${base}/v1`, headers: { Host: "x" } }, "api"))
    ).toBe("config_invalid")
    expect(
      await codeOf(
        c.get({ url: `${base}/v1`, headers: { "x-k": "a\r\nb" } }, "api")
      )
    ).toBe("config_invalid")
    expect(server.requests).toHaveLength(0)
  })

  it("stops on abort without retrying", async () => {
    server.mode = "server_error"
    const ac = new AbortController()
    ac.abort()
    expect(
      await codeOf(
        client({ signal: ac.signal }).get({ url: `${base}/v1/products` }, "api")
      )
    ).toBe("unavailable")
  })

  it("never logs secrets, paths, query strings or bodies", async () => {
    const { lines, logger } = recordingLogger()
    server.requireHeader = { name: "X-Api-Key", value: "zqy8" }
    await client({ logger }).get(
      {
        url: `${base}/v1/products?token_hint=QUERYVALUE`,
        headers: { "X-Api-Key": "zqy8" },
      },
      "api"
    )
    server.mode = "server_error"
    await client({ logger })
      .get(
        {
          url: `${base}/v1/products?token_hint=QUERYVALUE`,
          headers: { "X-Api-Key": "zqy8" },
        },
        "api"
      )
      .catch(() => {})
    const all = lines.join("\n")
    // Launch-week alert signal (B126-04): the failure line names host and code only.
    const failed = lines
      .map((l) => JSON.parse(l))
      // The recorder lets fields.code shadow the event name: the terminal
      // failure is the one line with an attempt and no retry delay.
      .filter((l) => l.attempt !== undefined && l.delay_ms === undefined)
    expect(failed.length).toBeGreaterThan(0)
    for (const f of failed)
      expect(Object.keys(f).sort()).toEqual(
        expect.arrayContaining(["attempt", "code", "host"])
      )
    expect(lines.length).toBeGreaterThan(2)
    for (const s of ["zqy8", "QUERYVALUE", "/v1/products", "ACME-P1"])
      expect(all).not.toContain(s)
  })
})
