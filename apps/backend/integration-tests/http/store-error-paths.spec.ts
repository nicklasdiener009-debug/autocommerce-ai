import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { errorShapeProblems } from "../../src/api/__tests__/contract/error-shape"

/**
 * B147-05b: error answers of checkout start, order status and the
 * self-service routes over real HTTP: expected status, one {code, message}
 * body, no stack, path or internal id. Synthetic data only.
 */
applyTestEnv()
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let key = ""
    let channel = ""
    const seen: string[] = []
    let seq = 0
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const headers = (k = key) => ({
      "x-publishable-api-key": k,
      "x-forwarded-for": `203.0.113.${(++ipSeq % 250) + 1}`,
    })
    const post = async (path: string, body: unknown, k = key) => {
      const r = await api.post(path, body, { ...ok, headers: headers(k) })
      seen.push(
        `${path.split("/").slice(-2).join("/")}:${r.status}:${r.data?.code}`
      )
      return r
    }
    const get = (path: string, k = key) =>
      api.get(path, { ...ok, headers: headers(k) })

    beforeAll(async () => {
      container = getContainer()
      const [ch] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Errors A" }])
      channel = ch.id
      const { result } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [{ title: "err", type: "publishable", created_by: "" }],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: [channel] },
      })
      key = result[0].token
    })
    beforeEach(() => {
      process.env.RATE_LIMIT_PREFIX = `${TEST_ENV.RATE_LIMIT_PREFIX}:err${++seq}`
    })

    const expectError = (res: any, status: number, code?: string) => {
      expect(res.status).toBe(status)
      expect(errorShapeProblems(res.data)).toEqual([])
      if (code) expect(res.data.code).toBe(code)
      expect(JSON.stringify(res.data)).not.toMatch(/stack|node_modules/i)
    }

    describe("checkout start", () => {
      it("unknown cart", async () => {
        const res = await post(
          "/store/ac/checkout/cart_does_not_exist/start",
          {}
        )
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
        expect(errorShapeProblems(res.data)).toEqual([])
      })
      it("malformed cart id", async () => {
        const res = await post("/store/ac/checkout/..%2Fetc/start", {})
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
        expect(errorShapeProblems(res.data)).toEqual([])
      })
      it("empty cart in the key's store", async () => {
        const cart = await container
          .resolve(Modules.CART)
          .createCarts({ currency_code: "eur", sales_channel_id: channel })
        const res = await post(`/store/ac/checkout/${cart.id}/start`, {})
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
        expect(errorShapeProblems(res.data)).toEqual([])
      })
    })

    describe("order status", () => {
      it("unknown order reference is a plain 404", async () => {
        const res = await get("/store/ac/orders/ordref_unknown/status?token=x")
        expectError(res, 404)
      })
      it("reference with odd characters", async () => {
        const res = await get("/store/ac/orders/%3Cscript%3E/status")
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
        expect(errorShapeProblems(res.data)).toEqual([])
      })
    })

    describe("self-service", () => {
      for (const route of [
        "cancel-request",
        "return-request",
        "order-lines",
        "privacy-request",
      ]) {
        it(`${route}: empty body is a 4xx error body`, async () => {
          const res = await post(`/store/ac/self-service/${route}`, {})
          expect(res.status).toBeGreaterThanOrEqual(400)
          expect(res.status).toBeLessThan(500)
          expect(errorShapeProblems(res.data)).toEqual([])
        })
        it(`${route}: unknown order answers the same body whoever asks`, async () => {
          const body = (id: number, email: string) =>
            route === "privacy-request"
              ? {
                  kind: "access",
                  email,
                  order_ref: `ref_${id}`,
                  token: "t".repeat(40),
                }
              : route === "return-request"
                ? {
                    order: { display_id: id, email },
                    reason_code: "changed_mind",
                  }
                : { order: { display_id: id, email } }
          const a = await post(
            `/store/ac/self-service/${route}`,
            body(99_999_999, "nobody@example.test")
          )
          const b = await post(
            `/store/ac/self-service/${route}`,
            body(99_999_998, "other@example.test")
          )
          expect(a.status).toBe(b.status)
          expect(a.data).toEqual(b.data)
          if (route !== "privacy-request") expectError(a, 404, "not_found")
          else expect(a.status).toBeLessThan(500)
        })
      }
      it("without a publishable key the request is refused with a 4xx", async () => {
        const res = await api.post(
          "/store/ac/self-service/cancel-request",
          { display_id: 1, email: "a@example.test" },
          ok
        )
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
        expect(JSON.stringify(res.data)).not.toMatch(/stack|node_modules/i)
      })
    })
  },
})
