/**
 * B137-01 SSRF and fetch hardening: private / metadata targets (literal and
 * via DNS), rebinding across a redirect hop, one time budget for the whole
 * redirect chain, and DNS resolution bounded by the budget and by abort.
 */
import { EventEmitter } from "node:events"
import { ConnectorError } from "../../contract"
import { checkTarget, createSafeHttpClient, isBlockedAddress } from ".."
import { withDeadline } from "../client"
import { SupplierTestServer } from "../../../../../integration-tests/fixtures/supplier-server"

const RL = { requests_per_minute: 6000, max_concurrent: 4 }
const PUBLIC = [{ address: "93.184.216.34", family: 4 }]

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return "ok"
  } catch (e) {
    if (e instanceof ConnectorError) return e.code
    throw e
  }
}

/** Fails the test instead of hanging it when the client never settles. */
function within<T>(p: Promise<T>, ms: number): Promise<T | "hung"> {
  return Promise.race([
    p,
    new Promise<"hung">((r) => setTimeout(() => r("hung"), ms).unref()),
  ])
}

type Step = { status: number; location?: string; delayMs?: number }

/** Fake https transport: plays `steps` in order, records hosts and pinned addresses. */
function scripted(steps: Step[] | ((path: string) => Step)) {
  const seen: { path: string; address?: string }[] = []
  let i = 0
  const fn = ((options: any, cb: any) => {
    const req = new EventEmitter() as any
    let destroyed = false
    req.destroy = () => {
      destroyed = true
    }
    req.end = () => {
      options.lookup(options.host, {}, (_e: unknown, address: string) =>
        seen.push({ path: options.path, address })
      )
      const step =
        typeof steps === "function"
          ? steps(options.path)
          : steps[Math.min(i++, steps.length - 1)]
      setTimeout(() => {
        if (destroyed) return
        const res = new EventEmitter() as any
        res.statusCode = step.status
        res.headers = step.location
          ? { location: step.location }
          : { "content-type": "application/json" }
        res.destroy = () => {}
        cb(res)
        if (!step.location) {
          res.emit("data", Buffer.from("[]"))
          res.emit("end")
        }
      }, step.delayMs ?? 0)
    }
    return req
  }) as any
  return { fn, seen }
}

const noSleep = async () => {}

describe("B137-01 private, loopback and metadata targets", () => {
  // Worst case: an operator lists the dangerous host itself.
  const literalHosts = [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "192.168.1.1",
    "172.16.0.1",
    "100.100.100.200", // Alibaba metadata (CGNAT range)
    "0.0.0.0",
  ]
  it.each(literalHosts)(
    "refuses https://%s even when allow-listed",
    async (h) => {
      const c = createSafeHttpClient({
        supplierId: `lit-${h}`,
        rateLimit: RL,
        env: { SUPPLIER_FEED_HOSTS: h },
        sleep: noSleep,
        resolve: async () => {
          throw new Error("a literal must not be resolved")
        },
      })
      expect(
        await codeOf(c.get({ url: `https://${h}/latest/meta-data/` }, "feed"))
      ).toBe("host_not_allowed")
    }
  )

  it.each([
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "fd00:ec2::254", // AWS IMDS IPv6
    "fe80::1",
    "64:ff9b::a9fe:a9fe", // NAT64 of 169.254.169.254
    "2002:a9fe:a9fe::1", // 6to4 of 169.254.169.254
    "2001:0:4136:e378:8000:63bf:3fff:fdd2", // Teredo
  ])("classifies IPv6 %s as blocked", (a) => {
    expect(isBlockedAddress(a)).toBe(true)
  })

  it.each([
    "https://2130706433/", // decimal 127.0.0.1
    "https://0x7f.0.0.1/",
    "https://017700000001/",
    "https://127.1/",
    "https://[::ffff:7f00:1]/",
    "https://localhost/",
    "https://metadata.google.internal/",
  ])(
    "normalised or named loopback/metadata %s is not on an allow-list",
    (u) => {
      const env = { SUPPLIER_FEED_HOSTS: "feed.example.test" }
      expect(() => checkTarget(u, "feed", env)).toThrow(ConnectorError)
    }
  )

  it.each([
    "http://feed.example.test/",
    "file:///etc/passwd",
    "ftp://feed.example.test/x",
    "gopher://feed.example.test:70/_x",
    "data:text/plain,hi",
    "https://feed.example.test:8443/",
    "https://user:pw@feed.example.test/",
    "//feed.example.test/x",
  ])("refuses scheme, port or credentials in %s", (u) => {
    const env = { SUPPLIER_FEED_HOSTS: "feed.example.test" }
    expect(() => checkTarget(u, "feed", env)).toThrow(ConnectorError)
  })

  it("refuses http://127.0.0.1:<port> outside the explicit test flag", () => {
    for (const env of [
      { NODE_ENV: "production", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" },
      { NODE_ENV: "test" },
    ]) {
      expect(() => checkTarget("http://127.0.0.1:9000/x", "feed", env)).toThrow(
        ConnectorError
      )
    }
  })

  it.each([
    "127.0.0.1",
    "169.254.169.254",
    "10.1.2.3",
    "::ffff:10.0.0.1",
    "fd00::1",
  ])("refuses an allow-listed name that resolves to %s", async (address) => {
    const t = scripted([{ status: 200 }])
    const c = createSafeHttpClient({
      supplierId: `dns-${address}`,
      rateLimit: RL,
      env: { SUPPLIER_FEED_HOSTS: "feed.example.test" },
      sleep: noSleep,
      resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }],
      transport: { https: t.fn, http: t.fn },
    })
    expect(
      await codeOf(c.get({ url: "https://feed.example.test/f.csv" }, "feed"))
    ).toBe("host_not_allowed")
    expect(t.seen).toHaveLength(0)
  })
})

describe("B137-01 redirects", () => {
  it("re-checks DNS on every hop: a rebinding answer on hop 2 is refused", async () => {
    let calls = 0
    const t = scripted([{ status: 302, location: "/next" }, { status: 200 }])
    const c = createSafeHttpClient({
      supplierId: "rebind-hop",
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      sleep: noSleep,
      resolve: async () =>
        ++calls === 1 ? PUBLIC : [{ address: "169.254.169.254", family: 4 }],
      transport: { https: t.fn, http: t.fn },
    })
    expect(
      await codeOf(c.get({ url: "https://api.example.test/v1" }, "api"))
    ).toBe("host_not_allowed")
    expect(t.seen.map((s) => s.address)).toEqual(["93.184.216.34"])
  })

  it.each([
    "http://api.example.test/x",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/",
    "https://api.example.test:8443/",
    "https://user:pw@api.example.test/",
    "file:///etc/passwd",
  ])("does not follow a redirect to %s", async (location) => {
    const t = scripted([{ status: 302, location }, { status: 200 }])
    const c = createSafeHttpClient({
      supplierId: `redir-${location}`,
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      sleep: noSleep,
      resolve: async () => PUBLIC,
      transport: { https: t.fn, http: t.fn },
    })
    expect(
      await codeOf(c.get({ url: "https://api.example.test/v1" }, "api"))
    ).toBe("redirect_blocked")
    expect(t.seen).toHaveLength(1)
  })

  it("images never follow redirects, and a private target is unsafe", async () => {
    const t = scripted([
      { status: 302, location: "https://169.254.169.254/x.png" },
    ])
    const c = createSafeHttpClient({
      supplierId: "img-redir",
      rateLimit: RL,
      env: { CATALOGUE_IMAGE_HOSTS: "img.example.test,169.254.169.254" },
      sleep: noSleep,
      resolve: async () => PUBLIC,
      transport: { https: t.fn, http: t.fn },
    })
    expect(
      await codeOf(c.get({ url: "https://img.example.test/a.png" }, "image"))
    ).toBe("redirect_blocked")
    expect(t.seen).toHaveLength(1)
  })
})

describe("B137-01 time budget", () => {
  it("applies timeout_ms to the whole redirect chain, not to each hop", async () => {
    // 4 hops of 60 ms each: 240 ms in total against a 150 ms budget.
    const next: Record<string, string> = { "/v1": "/a", "/a": "/b", "/b": "/c" }
    const t = scripted((path) =>
      next[path]
        ? { status: 302, location: next[path], delayMs: 60 }
        : { status: 200, delayMs: 60 }
    )
    const c = createSafeHttpClient({
      supplierId: "chain-budget",
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      sleep: noSleep,
      resolve: async () => PUBLIC,
      transport: { https: t.fn, http: t.fn },
      // No retry, so the measurement is one logical request.
      random: () => 0,
    })
    const started = Date.now()
    const code = await codeOf(
      c.get({ url: "https://api.example.test/v1", timeout_ms: 150 }, "api")
    )
    // timeout is retryable: every attempt gets one 150 ms budget for its chain.
    expect(code).toBe("timeout")
    expect(Date.now() - started).toBeLessThan(4 * 150 + 400)
  })

  it("bounds DNS resolution by timeout_ms (a hanging resolver does not hang the run)", async () => {
    const c = createSafeHttpClient({
      supplierId: "dns-hang",
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      sleep: noSleep,
      resolve: () => new Promise(() => {}),
    })
    const r = await within(
      codeOf(
        c.get({ url: "https://api.example.test/v1", timeout_ms: 30 }, "api")
      ),
      2_000
    )
    expect(r).toBe("timeout")
  })

  it("abort during DNS resolution stops the request at once", async () => {
    const ac = new AbortController()
    const c = createSafeHttpClient({
      supplierId: "dns-abort",
      rateLimit: RL,
      env: { SUPPLIER_API_HOSTS: "api.example.test" },
      sleep: noSleep,
      signal: ac.signal,
      resolve: () => new Promise(() => {}),
    })
    const p = codeOf(c.get({ url: "https://api.example.test/v1" }, "api"))
    setTimeout(() => ac.abort(), 20)
    expect(await within(p, 2_000)).toBe("unavailable")
  })

  it("withDeadline passes values and errors through and clears its timer", async () => {
    await expect(withDeadline(Promise.resolve(7), 50)).resolves.toBe(7)
    await expect(
      withDeadline(Promise.reject(new ConnectorError("unavailable", "x")), 50)
    ).rejects.toMatchObject({ code: "unavailable" })
    const ac = new AbortController()
    ac.abort()
    await expect(
      withDeadline(new Promise(() => {}), 50, ac.signal)
    ).rejects.toMatchObject({ code: "unavailable" })
  })
})

describe("B137-01 against the controlled supplier server", () => {
  const server = new SupplierTestServer()
  let base: string
  beforeAll(async () => {
    base = await server.start()
  })
  afterAll(() => server.stop())
  beforeEach(() => server.reset())

  it("a slow-drip body is cut by the total timeout", async () => {
    server.mode = "slow"
    server.slowMs = 400
    server.failTimes = 10
    const c = createSafeHttpClient({
      supplierId: "drip",
      rateLimit: RL,
      env: { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" },
      sleep: noSleep,
    })
    expect(
      await codeOf(c.get({ url: `${base}/v1/products`, timeout_ms: 80 }, "api"))
    ).toBe("timeout")
  })

  it("a declared or streamed oversize body is too_large", async () => {
    server.mode = "oversized"
    const c = createSafeHttpClient({
      supplierId: "big",
      rateLimit: RL,
      env: { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" },
      sleep: noSleep,
    })
    expect(
      await codeOf(
        c.get({ url: `${base}/v1/products`, max_bytes: 1024 }, "api")
      )
    ).toBe("too_large")
  })
})
