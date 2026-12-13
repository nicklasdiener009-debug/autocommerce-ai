import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  authFailureLimit,
  authIpRateLimit,
  capCartLines,
  capStorePagination,
  STORE_MAX_OFFSET,
  STORE_MAX_PAGE_LIMIT,
  storeCartCreateRateLimit,
  storePromotionRateLimit,
  validateCartCreateItems,
} from "../public-abuse"
import { closeRateLimitRedis } from "../../../lib/rate-limit/redis"

/**
 * AG-015-38 public abuse guards with fake requests. The HTTP spec
 * (integration-tests/http/security/public-abuse.spec.ts) runs them for real.
 */

const SAVED = { ...process.env }
let seq = 0

function res() {
  const r: any = { statusCode: 200, headers: {} as Record<string, string> }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  return r
}

function req(over: Record<string, unknown> = {}): any {
  return {
    query: {},
    params: {},
    body: {},
    headers: {},
    socket: { remoteAddress: `198.51.100.${(++seq % 250) + 1}` },
    scope: { resolve: () => ({ warn: () => undefined }) },
    ...over,
  }
}

async function run(mw: any, r: any) {
  const out = res()
  let passed = false
  await mw(r, out, () => {
    passed = true
  })
  return { passed, out }
}

beforeEach(() => {
  process.env = { ...SAVED }
  delete process.env.REDIS_URL
  process.env.TRUSTED_PROXY_HOPS = "0"
  process.env.RATE_LIMIT_PREFIX = `ac:rl:unit:${Date.now()}:${seq}`
})
afterAll(async () => {
  process.env = SAVED
  await closeRateLimitRedis()
})

describe("capStorePagination", () => {
  it.each([
    [{}, true],
    [{ limit: "50" }, true],
    [{ limit: String(STORE_MAX_PAGE_LIMIT), offset: "0" }, true],
    [{ offset: String(STORE_MAX_OFFSET) }, true],
    [{ limit: String(STORE_MAX_PAGE_LIMIT + 1) }, false],
    [{ limit: "100000" }, false],
    [{ limit: "-1" }, false],
    [{ limit: "1e9" }, false],
    [{ limit: ["1", "99999"] }, false],
    [{ offset: String(STORE_MAX_OFFSET + 1) }, false],
    [{ offset: "abc" }, false],
  ])("query %j passes: %s", async (query, ok) => {
    const { passed, out } = await run(capStorePagination, req({ query }))
    expect(passed).toBe(ok)
    if (!ok) {
      expect(out.statusCode).toBe(400)
      expect(out.body.code).toBe("invalid_pagination")
    }
  })
})

describe("validateCartCreateItems", () => {
  it("passes a body without items and items within the rules", async () => {
    expect((await run(validateCartCreateItems, req())).passed).toBe(true)
    const body = { items: [{ variant_id: "v1", quantity: 10 }] }
    expect((await run(validateCartCreateItems, req({ body }))).passed).toBe(
      true
    )
  })

  it.each([
    [{ items: [{ variant_id: "v1", quantity: 500 }] }, "invalid_quantity"],
    [{ items: [{ variant_id: "v1", quantity: 1.5 }] }, "invalid_quantity"],
    [{ items: [{ variant_id: "v1" }] }, "invalid_quantity"],
    [{ items: [null] }, "invalid_quantity"],
    [{ items: "v1" }, "too_many_lines"],
    [
      {
        items: Array.from({ length: 26 }, (_, i) => ({
          variant_id: `v${i}`,
          quantity: 1,
        })),
      },
      "too_many_lines",
    ],
  ])("refuses %j with %s", async (body, code) => {
    const { passed, out } = await run(validateCartCreateItems, req({ body }))
    expect(passed).toBe(false)
    expect(out.statusCode).toBe(400)
    expect(out.body.code).toBe(code)
  })
})

describe("capCartLines", () => {
  const withCart = (items: string[], variant: string) =>
    req({
      params: { id: "cart_1" },
      body: { variant_id: variant, quantity: 1 },
      scope: {
        resolve: (k: string) => {
          expect(k).toBe(ContainerRegistrationKeys.QUERY)
          return {
            graph: async () => ({
              data: [
                { id: "cart_1", items: items.map((v) => ({ variant_id: v })) },
              ],
            }),
          }
        },
      },
    })

  it("refuses a new line once the cart is full, allows more of a line it has", async () => {
    process.env.STORE_MAX_CART_LINES = "2"
    expect((await run(capCartLines, withCart(["a"], "b"))).passed).toBe(true)
    const full = await run(capCartLines, withCart(["a", "b"], "c"))
    expect(full.passed).toBe(false)
    expect(full.out.body.code).toBe("too_many_lines")
    expect((await run(capCartLines, withCart(["a", "b"], "a"))).passed).toBe(
      true
    )
  })
})

/** Runs authFailureLimit; the "route" answers `status` if it gets through. */
async function runAuth(r: any, status: number): Promise<number> {
  const out = res()
  const listeners: (() => void)[] = []
  out.on = (ev: string, fn: () => void) => ev === "finish" && listeners.push(fn)
  let passed = false
  await authFailureLimit(r, out, () => {
    passed = true
  })
  if (!passed) return out.statusCode
  out.statusCode = status
  listeners.forEach((fn) => fn())
  await new Promise((resolve) => setTimeout(resolve, 5))
  return status
}

describe("public limiters", () => {
  it("counts IPv6 clients by /64 (rotating inside the /64 does not reset)", async () => {
    process.env.STORE_CART_CREATE_RATE_LIMIT = "2"
    const ip = (n: number) =>
      req({ socket: { remoteAddress: `2001:db8:7:9::${n}` } })
    expect((await run(storeCartCreateRateLimit, ip(1))).passed).toBe(true)
    expect((await run(storeCartCreateRateLimit, ip(2))).passed).toBe(true)
    const third = await run(storeCartCreateRateLimit, ip(3))
    expect(third.passed).toBe(false)
    expect(third.out.statusCode).toBe(429)
    expect(third.out.headers["Retry-After"]).toBeDefined()
  })

  it("counts promotion attempts per IP", async () => {
    process.env.STORE_PROMOTION_RATE_LIMIT = "1"
    const r = () => req({ socket: { remoteAddress: "192.0.2.77" } })
    expect((await run(storePromotionRateLimit, r())).passed).toBe(true)
    expect((await run(storePromotionRateLimit, r())).out.statusCode).toBe(429)
  })

  it("logs admin.lockout when an admin sign-in is refused, never for customers or with the account (B143-02)", async () => {
    process.env.AUTH_IDENTIFIER_IP_RATE_LIMIT = "1"
    const warns: string[] = []
    const mk = (actor: string, email: string) =>
      req({
        params: { actor_type: actor, auth_provider: "emailpass" },
        body: { email, password: "x" },
        socket: { remoteAddress: "192.0.2.90" },
        scope: { resolve: () => ({ warn: (m: string) => warns.push(m) }) },
      })
    await runAuth(mk("user", "lock@x.test"), 401)
    expect(await runAuth(mk("user", "lock@x.test"), 200)).toBe(429)
    const line = warns.find((w) => w.includes("admin.lockout"))
    expect(line).toMatch(
      /^\[auth\] admin\.lockout limiter=auth_fail_identifier_ip retry_after_s=\d+$/
    )
    expect(line).not.toContain("lock@x.test")
    warns.length = 0
    await runAuth(mk("customer", "c@x.test"), 401)
    expect(await runAuth(mk("customer", "c@x.test"), 200)).toBe(429)
    expect(warns.some((w) => w.includes("admin.lockout"))).toBe(false)
  })

  it("counts only failed logins, per account and IP and per account", async () => {
    process.env.AUTH_IDENTIFIER_IP_RATE_LIMIT = "2"
    process.env.AUTH_IDENTIFIER_RATE_LIMIT = "3"
    const login = (email: string, ip: string, status: number) => {
      const r = req({
        params: { actor_type: "user", auth_provider: "emailpass" },
        body: { email, password: "x" },
        socket: { remoteAddress: ip },
      })
      return runAuth(r, status)
    }
    // Successes never count.
    for (let i = 0; i < 5; i++)
      expect(await login("owner@x.test", "192.0.2.10", 200)).toBe(200)
    // Two failures from one IP lock that IP for this account only.
    expect(await login("owner@x.test", "192.0.2.11", 401)).toBe(401)
    expect(await login(" OWNER@x.test", "192.0.2.11", 401)).toBe(401)
    expect(await login("owner@x.test", "192.0.2.11", 200)).toBe(429)
    // The owner's own IP is unaffected...
    expect(await login("owner@x.test", "192.0.2.10", 200)).toBe(200)
    // ...until failures from many IPs pass the per-account ceiling.
    expect(await login("owner@x.test", "192.0.2.12", 401)).toBe(401)
    expect(await login("owner@x.test", "192.0.2.10", 200)).toBe(429)
    // Another actor type is another account.
    const other = req({
      params: { actor_type: "customer", auth_provider: "emailpass" },
      body: { email: "owner@x.test" },
      socket: { remoteAddress: "192.0.2.11" },
    })
    expect(await runAuth(other, 200)).toBe(200)
  })

  it("never counts a token refresh against the auth IP limit", async () => {
    process.env.AUTH_IP_RATE_LIMIT = "1"
    const r = (actor: string) =>
      req({
        params: { actor_type: actor },
        socket: { remoteAddress: "192.0.2.88" },
      })
    for (let i = 0; i < 3; i++) {
      expect((await run(authIpRateLimit, r("token"))).passed).toBe(true)
    }
    expect((await run(authIpRateLimit, r("user"))).passed).toBe(true)
    expect((await run(authIpRateLimit, r("user"))).out.statusCode).toBe(429)
  })

  it("fails closed when Redis is down", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    const login = req({
      params: { actor_type: "user" },
      body: { email: "owner@x.test" },
    })
    expect(await runAuth(login, 200)).toBe(429)
    for (const mw of [storeCartCreateRateLimit, authIpRateLimit]) {
      const { passed, out } = await run(
        mw,
        req({ params: { actor_type: "user" } })
      )
      expect(passed).toBe(false)
      expect(out.statusCode).toBe(429)
    }
  })
})
