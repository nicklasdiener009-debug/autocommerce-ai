import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { asValue } from "@medusajs/framework/awilix"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"
import { ORDER_OPS_MODULE } from "../../src/modules/order-ops"
import type { OrderOpsModuleService } from "../../src/modules/order-ops"
import {
  MARKETING_MAILER_KEY,
  MockMailOutbox,
} from "../../src/workflows/marketing-ops/sources"

/**
 * AG-016-01 customer self-service store routes (commerce-operations.md 15),
 * end to end: the publishable key decides the store, an order is proven by
 * display id + canonical e-mail (+ optional reference and token), every
 * failed proof is the same 404, limits fail closed, and every route only
 * records a request. All data is synthetic.
 */

applyTestEnv()
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "8"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
process.env.TRUSTED_PROXY_HOPS = "1"
process.env.MARKETING_CONSENT_HASH_KEY =
  "self-service-spec-consent-hmac-test-value"
jest.setTimeout(240 * 1000)

const CANCEL = "/store/ac/self-service/cancel-request"
const LINES = "/store/ac/self-service/order-lines"
const RETURN = "/store/ac/self-service/return-request"
const PRIVACY = "/store/ac/self-service/privacy-request"
const SIGNUP = "/store/ac/marketing/consent/signup"
const CONFIRM = "/store/ac/marketing/consent/confirm"
const NOT_FOUND = { code: "not_found", message: "Order not found" }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let storeA = ""
    let storeB = ""
    let keyA = ""
    let keyB = ""
    let keyAB = ""
    let outbox: MockMailOutbox
    let order = {
      id: "",
      display_id: 0,
      ref: "",
      token: "",
      email: "",
      line: "",
    }
    let seq = 0
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const nextIp = () => `203.0.113.${(++ipSeq % 250) + 1}`
    const post = (path: string, body: unknown, key = keyA, ip = nextIp()) =>
      api.post(path, body, {
        ...ok,
        headers: { "x-publishable-api-key": key, "x-forwarded-for": ip },
      })
    const proof = (over: Record<string, unknown> = {}) => ({
      display_id: order.display_id,
      email: order.email,
      ...over,
    })
    const ops = () => container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const count = async (table: string, where = "true", args: unknown[] = []) =>
      Number(
        (
          await pg().raw(
            `select count(*)::int as n from ${table} where ${where}`,
            args
          )
        ).rows[0].n
      )

    async function createKey(title: string, channels: string[]) {
      const { result } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title, type: "publishable", created_by: "" }] },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: channels },
      })
      return result[0].token
    }

    async function seedOrder(channel: string) {
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: channel })
      const email = `self-service${++seq}@example.test`
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: channel,
        email,
        items: [{ title: "Synthetic item", quantity: 2, unit_price: 1000 }],
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: created.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await container
        .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
        .issueAccess(cart.id)
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "order",
          fields: ["id", "display_id", "items.id"],
          filters: { id: created.id },
        })
      return {
        id: created.id,
        display_id: Number(data[0].display_id),
        ref: access.order_ref,
        token: access.access_token,
        email,
        line: data[0].items[0].id as string,
      }
    }

    beforeAll(async () => {
      container = getContainer()
      const channels = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Self A" }, { name: "Self B" }])
      storeA = channels[0].id
      storeB = channels[1].id
      keyA = await createKey("self A", [storeA])
      keyB = await createKey("self B", [storeB])
      keyAB = await createKey("self AB", [storeA, storeB])
    })

    beforeEach(async () => {
      // Display ids restart with each restored database: fresh limiter counters per test.
      process.env.RATE_LIMIT_PREFIX = `${TEST_ENV.RATE_LIMIT_PREFIX}:${++seq}`
      container = getContainer()
      outbox = new MockMailOutbox()
      container.register(MARKETING_MAILER_KEY, asValue(outbox))
      order = await seedOrder(storeA)
    })

    describe("cancel request", () => {
      it("records cancellation_requested and nothing else; repeats are idempotent", async () => {
        const r = await post(CANCEL, {
          order: proof(),
          reason: "changed_mind",
        })
        expect([r.status, r.data]).toEqual([
          202,
          { status: "cancellation_requested" },
        ])
        const row = await ops().get(order.id, storeA)
        expect(row.status).toBe("cancellation_requested")
        expect(row.last_reason).toBe("customer_cancel:order_email:changed_mind")
        const again = await post(CANCEL, { order: proof() })
        expect([again.status, again.data]).toEqual([
          202,
          { status: "cancellation_requested" },
        ])
        // The Medusa order itself is untouched (an admin decides).
        const { data } = await container
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({
            entity: "order",
            fields: ["status", "canceled_at"],
            filters: { id: order.id },
          })
        expect(data[0].canceled_at).toBeNull()
        expect(data[0].status).not.toBe("canceled")
      })

      it("accepts the canonical e-mail and records a token proof", async () => {
        const r = await post(CANCEL, {
          order: proof({
            email: `  ${order.email.toUpperCase()} `,
            order_ref: order.ref,
            token: order.token,
          }),
        })
        expect(r.status).toBe(202)
        expect((await ops().get(order.id, storeA)).last_reason).toBe(
          "customer_cancel:order_token:other"
        )
      })

      it("answers one 404 for unknown order, wrong e-mail, wrong token and another store", async () => {
        const other = await seedOrder(storeB)
        const answers = [
          await post(CANCEL, { order: proof({ display_id: 99_999_999 }) }),
          await post(CANCEL, {
            order: proof({ email: "someone.else@example.test" }),
          }),
          await post(CANCEL, {
            order: proof({ order_ref: order.ref, token: "wrong-token-value" }),
          }),
          await post(CANCEL, {
            order: proof({ order_ref: other.ref, token: other.token }),
          }),
          // Store B's order through store A's key, and A's order through B's key.
          await post(CANCEL, {
            order: { display_id: other.display_id, email: other.email },
          }),
          await post(CANCEL, { order: proof() }, keyB),
        ]
        for (const a of answers)
          expect([a.status, a.data]).toEqual([404, NOT_FOUND])
        expect(
          await count(
            "order_ops",
            `order_id in (?, ?) and status = 'cancellation_requested'`,
            [order.id, other.id]
          )
        ).toBe(0)
      })

      it("refuses an order that can no longer be cancelled", async () => {
        await ops().ensure({
          order_id: order.id,
          store_id: storeA,
          actor: { type: "system", id: "spec" },
        })
        await ops().transition({
          order_id: order.id,
          store_id: storeA,
          expected_from: "received",
          path: ["cancellation_requested", "cancelled"],
          actor: { type: "system", id: "spec" },
          reason_code: "spec_setup",
        })
        const r = await post(CANCEL, { order: proof() })
        expect(r.status).toBe(409)
        expect(r.data.code).toBe("not_cancellable")
      })

      it("needs a key with exactly one store and a valid body", async () => {
        const r = await post(CANCEL, { order: proof() }, keyAB)
        expect([r.status, r.data.code]).toEqual([400, "store_scope_required"])
        const bad = await post(CANCEL, { order: proof(), extra: 1 })
        expect([bad.status, bad.data.code]).toEqual([400, "invalid_request"])
        const half = await post(CANCEL, {
          order: proof({ order_ref: order.ref }),
        })
        expect([half.status, half.data.code]).toEqual([400, "invalid_request"])
      })

      it("counts every proof per order, so a correct guess after the limit is refused", async () => {
        for (let i = 0; i < 8; i++) {
          const r = await post(CANCEL, {
            order: proof({ email: `guess${i}@example.test` }),
          })
          expect(r.status).toBe(404)
        }
        const r = await post(CANCEL, { order: proof() })
        expect(r.status).toBe(429)
        expect(r.headers["retry-after"]).toBeDefined()
      })

      it("limits every call per IP before anything else", async () => {
        process.env.SELF_SERVICE_IP_RATE_LIMIT = "2"
        try {
          const ip = "198.18.0.7"
          expect((await post(CANCEL, {}, keyA, ip)).status).toBe(400)
          expect((await post(CANCEL, {}, keyA, ip)).status).toBe(400)
          expect((await post(CANCEL, {}, keyA, ip)).status).toBe(429)
        } finally {
          process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
        }
      })
    })

    describe("return request", () => {
      it("creates one return under review for the whole order", async () => {
        const r = await post(RETURN, {
          order: proof(),
          reason_code: "changed_mind",
        })
        expect(r.status).toBe(202)
        expect(r.data.status).toBe("under_review")
        expect(r.data.return_request_id).toMatch(/^pprtn_/)
        const again = await post(RETURN, {
          order: proof(),
          reason_code: "changed_mind",
        })
        expect(again.data.return_request_id).toBe(r.data.return_request_id)
        const [row] = (
          await pg().raw(`select * from return_request where id = ?`, [
            r.data.return_request_id,
          ])
        ).rows
        expect(row).toMatchObject({
          store_id: storeA,
          order_id: order.id,
          requested_by_type: "system",
          requested_by_id: "customer_self_service:order_email",
        })
        expect(row.lines).toEqual([{ order_line_id: order.line, quantity: 2 }])
      })

      it("checks lines against the order and isolates stores", async () => {
        const over = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
          lines: [{ order_line_id: order.line, quantity: 3 }],
        })
        expect([over.status, over.data.code]).toEqual([
          409,
          "quantity_exceeds_order",
        ])
        const foreign = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
          lines: [{ order_line_id: "ordli_not_in_order", quantity: 1 }],
        })
        expect([foreign.status, foreign.data.code]).toEqual([
          409,
          "line_not_in_order",
        ])
        const wrongStore = await post(
          RETURN,
          { order: proof(), reason_code: "damaged" },
          keyB
        )
        expect([wrongStore.status, wrongStore.data]).toEqual([404, NOT_FOUND])
        expect(await count("return_request", "order_id = ?", [order.id])).toBe(
          0
        )
      })
    })

    describe("partial returns (AG-016-03)", () => {
      it("lists the lines of a proven order with the returnable quantity", async () => {
        const r = await post(LINES, { order: proof() })
        expect(r.status).toBe(200)
        expect(r.data.lines).toEqual([
          {
            order_line_id: order.line,
            title: "Synthetic item",
            variant_title: null,
            quantity: 2,
            returnable_quantity: 2,
          },
        ])
        const withToken = await post(LINES, {
          order: proof({ order_ref: order.ref, token: order.token }),
        })
        expect(withToken.data.lines).toHaveLength(1)
      })

      it("answers one 404 for a wrong proof, another store and a wrong token", async () => {
        for (const [body, key] of [
          [{ order: proof({ email: "someone@example.test" }) }, keyA],
          [{ order: proof() }, keyB],
          [
            { order: proof({ order_ref: order.ref, token: "wrong-token" }) },
            keyA,
          ],
        ] as const) {
          const r = await post(LINES, body, key)
          expect([r.status, r.data]).toEqual([404, NOT_FOUND])
        }
        expect((await post(LINES, { order: proof() }, keyAB)).status).toBe(400)
      })

      it("takes a partial return out of the returnable quantity", async () => {
        const part = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
          lines: [{ order_line_id: order.line, quantity: 1 }],
        })
        expect(part.status).toBe(202)
        const after = await post(LINES, { order: proof() })
        expect(after.data.lines[0]).toMatchObject({
          quantity: 2,
          returnable_quantity: 1,
        })
        const over = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
          lines: [{ order_line_id: order.line, quantity: 2 }],
        })
        expect([over.status, over.data.code]).toEqual([
          409,
          "quantity_exceeds_order",
        ])
        const repeat = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
          lines: [{ order_line_id: order.line, quantity: 1 }],
        })
        expect(repeat.data.return_request_id).toBe(part.data.return_request_id)
        const rest = await post(RETURN, {
          order: proof(),
          reason_code: "damaged",
        })
        expect(rest.status).toBe(202)
        expect(rest.data.return_request_id).not.toBe(
          part.data.return_request_id
        )
        const none = await post(RETURN, {
          order: proof(),
          reason_code: "changed_mind",
        })
        expect([none.status, none.data.code]).toEqual([
          409,
          "nothing_returnable",
        ])
      })
    })

    describe("privacy request", () => {
      it("records a privacy request in the key's store and always answers received", async () => {
        const before = await count("privacy_request", "store_id = ?", [storeA])
        const r = await post(PRIVACY, {
          kind: "deletion",
          email: order.email,
          language: "de",
          order_ref: order.ref,
          token: order.token,
        })
        expect([r.status, r.data]).toEqual([202, { status: "received" }])
        const w = await post(PRIVACY, {
          kind: "access",
          email: "nobody@example.test",
          language: "en",
        })
        expect([w.status, w.data]).toEqual([202, { status: "received" }])
        expect(await count("privacy_request", "store_id = ?", [storeA])).toBe(
          before + 2
        )
        const rows = (
          await pg().raw(
            `select kind, identity_state, status from privacy_request where store_id = ? order by created_at desc limit 2`,
            [storeA]
          )
        ).rows
        expect(rows.map((x: any) => x.kind).sort()).toEqual([
          "access",
          "deletion",
        ])
        const bad = await post(PRIVACY, {
          kind: "correction",
          email: order.email,
          language: "en",
        })
        expect(bad.status).toBe(400)
      })
    })

    describe("newsletter", () => {
      it("double opt-in: sign-up answers received, the mailed token confirms once", async () => {
        const email = `news${++seq}@example.test`
        const r = await post(SIGNUP, { email, language: "nl" })
        expect([r.status, r.data]).toEqual([202, { status: "received" }])
        expect(JSON.stringify(r.data)).not.toContain("msub_")
        expect(outbox.sent).toHaveLength(1)
        const mail = outbox.sent[0]
        expect(mail.store_id).toBe(storeA)
        const link = {
          store_id: storeA,
          subject_key: mail.subject_key,
          token: mail.confirmation_token,
        }
        // Another store's id in the link, or another store's key: one 400.
        const wrong = await post(CONFIRM, { ...link, store_id: storeB })
        expect([wrong.status, wrong.data.code]).toEqual([400, "invalid_link"])
        const wrongKey = await post(CONFIRM, link, keyB)
        expect([wrongKey.status, wrongKey.data.code]).toEqual([
          400,
          "invalid_link",
        ])
        const badToken = await post(CONFIRM, {
          ...link,
          token: "x".repeat(32),
        })
        expect([badToken.status, badToken.data.code]).toEqual([
          400,
          "invalid_link",
        ])
        const c = await post(CONFIRM, link)
        expect([c.status, c.data]).toEqual([200, { status: "confirmed" }])
        const reuse = await post(CONFIRM, link)
        expect([reuse.status, reuse.data.code]).toEqual([400, "invalid_link"])
        // Signing up again with a confirmed address looks the same and mails nothing.
        const again = await post(SIGNUP, { email: email.toUpperCase() })
        expect([again.status, again.data]).toEqual([
          202,
          { status: "received" },
        ])
        expect(outbox.sent).toHaveLength(1)
      })

      it("limits sign-ups per address", async () => {
        process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "2"
        try {
          const email = `limit${++seq}@example.test`
          expect((await post(SIGNUP, { email })).status).toBe(202)
          expect((await post(SIGNUP, { email })).status).toBe(202)
          expect((await post(SIGNUP, { email })).status).toBe(429)
        } finally {
          process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
        }
      })
    })
  },
})
