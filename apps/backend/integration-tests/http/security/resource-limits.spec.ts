import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../../helpers"
import { seedDemo, type SeedResult } from "../../../src/scripts/seed-demo"
import { SELF_SERVICE_PATHS } from "../../../src/api/store/ac/self-service/shared"

/**
 * B137-02 resource limits: every public POST route answers hostile bodies
 * (deep nesting, oversize, huge arrays, prototype keys, wrong content types)
 * with a 4xx, never a 500, and the server keeps answering. Also the hostile
 * e-mail that made the canonicaliser backtrack exponentially (B137-02).
 */

applyTestEnv()
process.env.SUPPORT_CONTACT_RATE_LIMIT = "100000"
process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "100000"
process.env.SUPPORT_CONTACT_STORE_RATE_LIMIT = "100000"
process.env.MARKETING_CONSENT_RATE_LIMIT = "100000"
process.env.SELF_SERVICE_RATE_LIMIT = "100000"
process.env.AC_ENVIRONMENT = "test"
// Synthetic test value, built by concatenation (never a real key).
process.env.MARKETING_CONSENT_HASH_KEY =
  "resource-limits-consent-" + "x".repeat(16)
jest.setTimeout(300 * 1000)

const deep = (n: number) => "[".repeat(n) + "]".repeat(n)
const deepObj = (n: number) => '{"a":'.repeat(n) + "1" + "}".repeat(n)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let key = ""
    let cartId = ""

    const send = (path: string, body: string, type = "application/json") =>
      api.post(path, body, {
        validateStatus: () => true,
        transformRequest: [(d: unknown) => d],
        headers: { "x-publishable-api-key": key, "content-type": type },
        maxBodyLength: Infinity,
      })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      key = seed.publishable_key
      const r = await api.post(
        "/store/carts",
        { region_id: seed.region_ids.nl },
        { headers: { "x-publishable-api-key": key } }
      )
      cartId = r.data.cart.id
    })

    const routes = () => [
      ...new Set([
        "/store/carts",
        `/store/carts/${cartId}`,
        `/store/carts/${cartId}/line-items`,
        `/store/carts/${cartId}/promotions`,
        `/store/carts/${cartId}/shipping-methods`,
        `/store/ac/checkout/${cartId}/start`,
        "/store/ac/support/contact",
        "/store/ac/marketing/consent/signup",
        ...SELF_SERVICE_PATHS.filter((p) => !p.includes(":")),
        "/auth/customer/emailpass",
      ]),
    ]

    const bodies: [string, () => string, string?][] = [
      ["deeply nested array", () => deep(40_000)],
      ["deeply nested object", () => deepObj(15_000)],
      ["over 1 MB", () => JSON.stringify({ x: "a".repeat(1_100_000) })],
      [
        "10,000-item array",
        () =>
          JSON.stringify({
            items: Array.from({ length: 10_000 }, () => ({
              variant_id: "variant_x",
              quantity: 1,
            })),
            promo_codes: Array.from({ length: 10_000 }, (_, i) => `C${i}`),
          }),
      ],
      [
        "prototype keys",
        () =>
          '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}',
      ],
      ["invalid JSON", () => '{"a":'],
      [
        "urlencoded deep keys",
        () => "a" + "[b]".repeat(2000) + "=1&" + "c[]=1&".repeat(5000),
        "application/x-www-form-urlencoded",
      ],
    ]

    it.each(bodies.map(([n, b, t]) => [n, b, t] as const))(
      "%s: every public POST route answers 4xx, never 5xx",
      async (_n, body, type) => {
        const payload = body()
        const results: string[] = []
        for (const path of routes()) {
          const t = Date.now()
          const r = await send(path, payload, type)
          const took = Date.now() - t
          if (r.status >= 500 || took > 5000)
            results.push(`${path} ${r.status} ${took}ms`)
        }
        expect(results).toEqual([])
        expect(({} as any).polluted).toBeUndefined()
        const ready = await api.get("/ready", { validateStatus: () => true })
        expect(ready.status).toBeLessThan(500)
      }
    )

    it("a hostile e-mail on the contact form is refused within a second", async () => {
      const t = Date.now()
      const r = await send(
        "/store/ac/support/contact",
        JSON.stringify({
          topic: "question",
          email: "a".repeat(60) + "а@example.com",
          language: "en",
          message: "hello",
        })
      )
      expect(r.status).toBe(400)
      expect(Date.now() - t).toBeLessThan(1000)
    })

    it("a hostile e-mail on the consent signup is refused within a second", async () => {
      const t = Date.now()
      const r = await send(
        "/store/ac/marketing/consent/signup",
        JSON.stringify({ email: "a".repeat(60) + "а@example.com" })
      )
      expect({ status: r.status, body: r.data }).toEqual({
        status: 400,
        body: expect.anything(),
      })
      expect(Date.now() - t).toBeLessThan(1000)
    })
  },
})
