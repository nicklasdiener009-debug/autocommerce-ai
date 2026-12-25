import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../../helpers"
import { seedDemo, type SeedResult } from "../../../src/scripts/seed-demo"

/**
 * AG-015-38: abuse of the public store and auth routes, against the local
 * Medusa test server. Each test states the hardened behaviour; before the
 * fix every one of them got 200 (or the unthrottled answer). Synthetic data
 * only; nothing leaves the machine.
 */

applyTestEnv()
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)

const LIMIT_ENV = [
  "CUSTOMER_ACCOUNTS_ENABLED",
  "STORE_CART_CREATE_RATE_LIMIT",
  "STORE_CART_WRITE_RATE_LIMIT",
  "STORE_PROMOTION_RATE_LIMIT",
  "STORE_MAX_CART_LINES",
  "AUTH_IP_RATE_LIMIT",
  "AUTH_IDENTIFIER_RATE_LIMIT",
  "AUTH_IDENTIFIER_IP_RATE_LIMIT",
  "SUPPORT_CONTACT_STORE_RATE_LIMIT",
  "SUPPORT_CONTACT_IP_RATE_LIMIT",
  "SUPPORT_CONTACT_EMAIL_RATE_LIMIT",
]

const PREFIX = process.env.RATE_LIMIT_PREFIX!.slice(0, 50)
let testSeq = 0

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    /** A fresh IPv4 client. */
    const nextIp = () => `203.0.113.${(++ipSeq % 250) + 1}`
    const headers = (ip: string) => ({
      "x-publishable-api-key": seed.publishable_key,
      "x-forwarded-for": ip,
    })
    const get = (path: string, ip = nextIp()) =>
      api.get(path, { ...ok, headers: headers(ip) })
    const post = (path: string, body: unknown, ip = nextIp()) =>
      api.post(path, body, { ...ok, headers: headers(ip) })

    async function variantIds(): Promise<string[]> {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "sku"],
        filters: { sku: ["DEMO-MUG-STD", "DEMO-TOTE-STD"] },
      })
      return data.map((v: any) => v.id)
    }

    beforeEach(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      for (const k of LIMIT_ENV) delete process.env[k]
      // Fresh counters per test, so one test's hits never count in another.
      process.env.RATE_LIMIT_PREFIX = `${PREFIX}:${++testSeq}`
    })

    it("refuses an unbounded store page (limit and offset)", async () => {
      const region = `region_id=${seed.region_ids.nl}`
      expect((await get(`/store/products?${region}&limit=50`)).status).toBe(200)
      for (const q of ["limit=100000", "limit=-1", "offset=99999999"]) {
        const r = await get(`/store/products?${region}&${q}`)
        expect(r.status).toBe(400)
        expect(r.data.code).toBe("invalid_pagination")
      }
      const regions = await get("/store/regions?limit=5000")
      expect(regions.status).toBe(400)
    })

    it("limits cart creation per IPv6 /64 and fails the next one with 429", async () => {
      process.env.STORE_CART_CREATE_RATE_LIMIT = "2"
      const net = `2001:db8:${(++ipSeq).toString(16)}:1`
      const create = (host: number) =>
        post(
          "/store/carts",
          { region_id: seed.region_ids.nl },
          `${net}::${host}`
        )
      expect((await create(1)).status).toBe(200)
      expect((await create(2)).status).toBe(200)
      const third = await create(3)
      expect(third.status).toBe(429)
      expect(third.headers["retry-after"]).toBeDefined()
      // Another /64 is another client.
      const other = await post(
        "/store/carts",
        { region_id: seed.region_ids.nl },
        `2001:db8:${(++ipSeq).toString(16)}:2::1`
      )
      expect(other.status).toBe(200)
    })

    it("applies the line rules to items in the cart-create body", async () => {
      const [variant] = await variantIds()
      const big = await post("/store/carts", {
        region_id: seed.region_ids.nl,
        items: [{ variant_id: variant, quantity: 500 }],
      })
      expect(big.status).toBe(400)
      expect(big.data.code).toBe("invalid_quantity")
      const many = await post("/store/carts", {
        region_id: seed.region_ids.nl,
        items: Array.from({ length: 26 }, () => ({
          variant_id: variant,
          quantity: 1,
        })),
      })
      expect(many.status).toBe(400)
      expect(many.data.code).toBe("too_many_lines")
    })

    it("caps distinct lines per cart but allows more of a line it holds", async () => {
      process.env.STORE_MAX_CART_LINES = "1"
      const [a, b] = await variantIds()
      const ip = nextIp()
      const cart = await post(
        "/store/carts",
        { region_id: seed.region_ids.nl },
        ip
      )
      const id = cart.data.cart.id
      const add = (variant_id: string) =>
        post(`/store/carts/${id}/line-items`, { variant_id, quantity: 1 }, ip)
      expect((await add(a)).status).toBe(200)
      const second = await add(b)
      expect(second.status).toBe(400)
      expect(second.data.code).toBe("too_many_lines")
      expect((await add(a)).status).toBe(200)
    })

    it("limits cart writes and promotion code attempts per IP", async () => {
      const ip = nextIp()
      const cart = await post(
        "/store/carts",
        { region_id: seed.region_ids.nl },
        ip
      )
      const id = cart.data.cart.id
      process.env.STORE_PROMOTION_RATE_LIMIT = "2"
      const promo = (code: string) =>
        post(`/store/carts/${id}/promotions`, { promo_codes: [code] }, ip)
      expect((await promo("GUESS1")).status).not.toBe(429)
      expect((await promo("GUESS2")).status).not.toBe(429)
      expect((await promo("GUESS3")).status).toBe(429)

      process.env.STORE_CART_WRITE_RATE_LIMIT = "1"
      const ip2 = nextIp()
      const upd = () =>
        post(`/store/carts/${id}`, { email: "a@example.test" }, ip2)
      expect((await upd()).status).toBe(200)
      expect((await upd()).status).toBe(429)
    })

    it("limits admin login guesses per account across IPs and per IP", async () => {
      process.env.AUTH_IDENTIFIER_RATE_LIMIT = "3"
      const login = (email: string, ip: string) =>
        api.post(
          "/auth/user/emailpass",
          { email, password: "wrong-" + ipSeq },
          { ...ok, headers: { "x-forwarded-for": ip } }
        )
      const target = `owner-${Date.now()}@example.test`
      for (let i = 0; i < 3; i++) {
        expect((await login(target, nextIp())).status).toBe(401)
      }
      expect((await login(target, nextIp())).status).toBe(429)
      expect((await login(target.toUpperCase(), nextIp())).status).toBe(429)

      process.env.AUTH_IP_RATE_LIMIT = "2"
      const ip = nextIp()
      expect((await login(`a-${Date.now()}@example.test`, ip)).status).toBe(401)
      expect((await login(`b-${Date.now()}@example.test`, ip)).status).toBe(401)
      expect((await login(`c-${Date.now()}@example.test`, ip)).status).toBe(429)
    })

    it("refuses customer accounts by default: no register oracle, no address squatting (B182-01, D-016)", async () => {
      const email = `squat-${Date.now()}@example.test`
      const calls = [
        ["/auth/customer/emailpass/register", { email, password: "pw-x" }],
        ["/auth/customer/emailpass", { email, password: "pw-x" }],
        ["/auth/customer/emailpass/reset-password", { identifier: email }],
        ["/store/customers", { email }],
      ] as const
      for (const [path, body] of calls) {
        const r = await post(path, body)
        expect([path, r.status]).toEqual([path, 404])
      }
      // A second register of the same address answers the same: nothing was
      // created, and a taken address cannot be told apart from a free one.
      const again = await post("/auth/customer/emailpass/register", {
        email,
        password: "pw-x",
      })
      expect(again.status).toBe(404)
    })

    it("limits password reset requests per IP and failed registrations per account", async () => {
      // Customer accounts are off by default (B182-01); these limits must
      // still hold the day they are switched on.
      process.env.CUSTOMER_ACCOUNTS_ENABLED = "true"
      process.env.AUTH_IP_RATE_LIMIT = "1"
      const ip = nextIp()
      const email = `guest-${Date.now()}@example.test`
      const reset = () =>
        api.post(
          "/auth/customer/emailpass/reset-password",
          { identifier: email },
          { ...ok, headers: { "x-forwarded-for": ip } }
        )
      expect((await reset()).status).not.toBe(429)
      expect((await reset()).status).toBe(429)
      delete process.env.AUTH_IP_RATE_LIMIT

      // A password that passes the AG-015 password policy (min 12, not common),
      // so the register calls reach the identifier limiter.
      process.env.AUTH_IDENTIFIER_RATE_LIMIT = "1"
      const register = () =>
        api.post(
          "/auth/customer/emailpass/register",
          { email: `r-${email}`, password: "Vq7-registr8-" + ipSeq },
          { ...ok, headers: { "x-forwarded-for": nextIp() } }
        )
      // The first creates the identity (not a failure); the second fails
      // (address taken) and counts; the third is refused.
      expect((await register()).status).toBe(200)
      expect((await register()).status).toBe(401)
      expect((await register()).status).toBe(429)
      delete process.env.CUSTOMER_ACCOUNTS_ENABLED
    })

    it("contact form: refuses zero-width and look-alike address twins (SEC-0915-65)", async () => {
      const send = (email: string) =>
        post("/store/ac/support/contact", {
          email,
          language: "en",
          message: "Where is my parcel?",
        })
      expect((await send("buyer@example.test")).status).toBe(202)
      for (const twin of [
        "buy​er@example.test",
        "buyer⁠@example.test",
        "bуyer@example.test", // Cyrillic u
      ]) {
        const r = await send(twin)
        expect(r.status).toBe(400)
      }
    })

    it("contact form: a per-store ceiling holds against many IPs and addresses", async () => {
      process.env.SUPPORT_CONTACT_STORE_RATE_LIMIT = "2"
      const send = (n: number) =>
        post("/store/ac/support/contact", {
          email: `flood-${Date.now()}-${n}@example.test`,
          language: "en",
          message: "spam",
        })
      expect((await send(1)).status).toBe(202)
      expect((await send(2)).status).toBe(202)
      expect((await send(3)).status).toBe(429)
    })
  },
})
