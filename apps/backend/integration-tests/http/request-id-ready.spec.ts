import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_WEBHOOK_PATH } from "../../src/api/guards/stripe-webhook"

/**
 * AG-015-21: request id survives body parsing on a POST, the response header
 * carries the sanitised id, and GET /ready answers without authentication.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    const ok = { validateStatus: () => true }

    describe("request id", () => {
      it("is present inside a POST handler after body parsing and echoed", async () => {
        const logger = getContainer().resolve(
          ContainerRegistrationKeys.LOGGER
        ) as { warn: (m: string) => void }
        const lines: string[] = []
        const spy = jest.spyOn(logger, "warn").mockImplementation((m) => {
          lines.push(String(m))
        })
        const res = await api.post(
          STRIPE_WEBHOOK_PATH,
          { id: "evt_x", type: "x" },
          { ...ok, headers: { "x-request-id": "client-req-1234" } }
        )
        spy.mockRestore()
        expect(res.headers["x-request-id"]).toBe("client-req-1234")
        // The guard logs webhook.rejected (no signature) via formatLog.
        expect(lines.join("\n")).toContain(
          "[stripe-webhook] webhook.rejected reason=invalid_signature request_id=client-req-1234"
        )
      })

      it("replaces an unsafe client id with a generated one", async () => {
        const res = await api.get("/ready", {
          ...ok,
          headers: { "x-request-id": "bad id!" },
        })
        expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/)
      })
    })

    describe("GET /ready", () => {
      it("answers unauthenticated with checks and no internals", async () => {
        const res = await api.get("/ready", ok)
        expect(res.status).toBe(200)
        expect(res.data.status).toBe("ready")
        expect(Object.keys(res.data.checks).sort()).toEqual([
          "database",
          "pause_state",
          "redis",
        ])
        expect(res.headers["cache-control"]).toBe("no-store")
      })
    })
  },
})
void TEST_ENV
