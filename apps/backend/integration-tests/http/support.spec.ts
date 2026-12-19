import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import { SUPPORT_MODULE } from "../../src/modules/support"
import SupportModuleService from "../../src/modules/support/service"
import type OrderAccessModuleService from "../../src/modules/order-access/service"

/**
 * Support admin API (commerce-operations.md 5.1-5.4): store isolation by the
 * x-ac-store-id header, admin-user-only decisions (API keys 403), identity
 * only through a guest order reference and token, drafts grounded on
 * approved knowledge, nothing sent. All data is synthetic.
 */

applyTestEnv()
process.env.SUPPORT_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/support"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let reviewer: { headers: Record<string, string> }
    let storeA = ""
    let storeB = ""
    let order = { id: "", ref: "", token: "" }
    const ok = { validateStatus: () => true }

    const as = (
      auth: { headers: Record<string, string> },
      store: string | null
    ) => ({
      ...ok,
      headers: {
        ...auth.headers,
        ...(store ? { "x-ac-store-id": store } : {}),
      },
    })
    const get = (p: string, store: string | null = storeA, auth = admin) =>
      api.get(`${BASE}${p}`, as(auth, store))
    const post = (
      p: string,
      body: unknown = {},
      store: string | null = storeA,
      auth = admin
    ) => api.post(`${BASE}${p}`, body, as(auth, store))

    const newCase = async (body: string, store = storeA, language = "en") => {
      const r = await post(
        "/cases",
        { language, channel: "email", market: "nl", body },
        store
      )
      expect(r.status).toBe(201)
      return r.data.case.id as string
    }
    const approvedKnowledge = async (
      key: string,
      body: string,
      store = storeA,
      language = "en"
    ) => {
      const c = await post(
        "/knowledge",
        {
          key,
          language,
          body,
          source: "test-policy",
          owner: "support-lead",
          effective_from: "2026-01-01T00:00:00Z",
        },
        store
      )
      expect(c.status).toBe(201)
      const a = await post(`/knowledge/${c.data.item.id}/approve`, {}, store)
      expect(a.status).toBe(200)
      return a.data.item
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "support-routes@example.test" })
      const bearer = (actor_id: string) => ({
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: actor_id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      })
      admin = bearer(user.id)
      const second = await container
        .resolve(Modules.USER)
        .createUsers({ email: "support-routes-reviewer@example.test" })
      reviewer = bearer(second.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "support test key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const channels = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Support A" }, { name: "Support B" }])
      storeA = channels[0].id
      storeB = channels[1].id
    })

    beforeEach(async () => {
      // A guest order of store A with an access token, as checkout leaves it.
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: storeA })
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: storeA,
        email: "guest@example.test",
        items: [{ title: "Synthetic item", quantity: 1, unit_price: 1000 }],
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: created.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await container
        .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
        .issueAccess(cart.id)
      order = {
        id: created.id,
        ref: access.order_ref,
        token: access.access_token,
      }
    })

    it("requires the store scope header", async () => {
      expect((await get("/cases", null)).status).toBe(400)
      expect(
        (
          await post(
            "/cases",
            { language: "en", channel: "email", body: "x" },
            null
          )
        ).data.code
      ).toBe("store_scope_required")
      expect((await get("/cases", "bad store!")).status).toBe(400)
      // M1: the header must name an existing store (sales channel).
      const unknown = await get("/cases", "sc_does_not_exist")
      expect([unknown.status, unknown.data.code]).toEqual([
        404,
        "store_not_found",
      ])
    })

    it("creates, lists and reads cases only inside their store", async () => {
      const id = await newCase("Where is my order?")
      const list = await get("/cases")
      expect(list.status).toBe(200)
      expect(list.data.cases.map((c: any) => c.id)).toContain(id)
      expect(
        (await get("/cases", storeB)).data.cases.map((c: any) => c.id)
      ).not.toContain(id)
      const read = await get(`/cases/${id}`)
      expect(read.data.case.messages[0]).toMatchObject({
        direction: "inbound",
        body_redacted: "Where is my order?",
      })
      expect(read.data.case.messages[0]).not.toHaveProperty("body")
      // A case of store A is invisible and immutable from store B.
      expect((await get(`/cases/${id}`, storeB)).status).toBe(404)
      expect(
        (await post(`/cases/${id}/notes`, { body: "n" }, storeB)).status
      ).toBe(404)
      expect((await post(`/cases/${id}/classify`, {}, storeB)).status).toBe(404)
      expect(
        (
          await post(
            `/cases/${id}/escalate`,
            { reasons: ["manual_review"] },
            storeB
          )
        ).status
      ).toBe(404)
      expect((await post(`/cases/${id}/drafts`, {}, storeB)).status).toBe(404)
      expect(
        (
          await post(
            `/cases/${id}/identity`,
            { order_ref: order.ref, token: order.token },
            storeB
          )
        ).status
      ).toBe(404)
      expect((await get(`/cases/${id}`)).data.case).toMatchObject({
        status: expect.not.stringMatching(/^new$/),
        order_id: null,
        identity_state: "none",
      })
      expect((await get("/cases/bad id!")).status).toBe(404)
    })

    it("validates bodies strictly; an order id cannot be set from the request", async () => {
      expect(
        (
          await post("/cases", {
            language: "en",
            channel: "email",
            body: "x",
            order_id: "order_1",
          })
        ).status
      ).toBe(400)
      expect(
        (await post("/cases", { language: "fr", channel: "email", body: "x" }))
          .status
      ).toBe(400)
      expect(
        (
          await post("/cases", {
            language: "en",
            channel: "email",
            body: "x".repeat(10_001),
          })
        ).status
      ).toBe(400)
      expect((await get("/cases?status=bogus")).status).toBe(400)
      const id = await newCase("x")
      expect(
        (await post(`/cases/${id}/escalate`, { reasons: ["because"] })).status
      ).toBe(400)
      expect(
        (await post(`/cases/${id}/classify`, { category: "refund" })).status
      ).toBe(400)
    })

    it("auto-classifies at intake: a new case is never left in new", async () => {
      const r = await post("/cases", {
        language: "en",
        channel: "email",
        body: "Where is my order? It has not arrived yet.",
      })
      expect(r.status).toBe(201)
      expect(r.data.case).toMatchObject({
        status: "open",
        category: "delivery_delay",
      })
    })

    it("classifier failure at intake: escalated manual_review, never auto-handled; drafts refused", async () => {
      const spy = jest
        .spyOn(SupportModuleService.prototype, "recordClassification")
        .mockRejectedValue(new Error("boom"))
      try {
        const r = await post("/cases", {
          language: "en",
          channel: "email",
          body: "Where is my order?",
        })
        expect(r.status).toBe(201)
        expect(r.data.case.status).toBe("escalated")
        expect(r.data.case.escalation_reasons).toEqual(["manual_review"])
        expect(r.data.case.category).toBeNull()
        const d = await post(`/cases/${r.data.case.id}/drafts`)
        expect(d.data.code).toBe("case_not_classified")
      } finally {
        spy.mockRestore()
      }
    })

    it("classify and fallback both fail: 201 with the case, sweep escalates it later", async () => {
      const c1 = jest
        .spyOn(SupportModuleService.prototype, "recordClassification")
        .mockRejectedValue(new Error("boom"))
      const c2 = jest
        .spyOn(SupportModuleService.prototype, "escalateCase")
        .mockRejectedValue(new Error("boom"))
      let id = ""
      try {
        const r = await post("/cases", {
          language: "en",
          channel: "email",
          body: "Where is my order?",
        })
        expect(r.status).toBe(201)
        expect(r.data.case.status).toBe("new")
        id = r.data.case.id
      } finally {
        c1.mockRestore()
        c2.mockRestore()
      }
      const svc = container.resolve<SupportModuleService>(SUPPORT_MODULE)
      expect(
        await svc.escalateStaleNewCases(-60_000, 100, {
          type: "system",
          id: "support_intake_sweep",
        })
      ).toBeGreaterThanOrEqual(1)
      expect((await get(`/cases/${id}`)).data.case).toMatchObject({
        status: "escalated",
        escalation_reasons: ["manual_review"],
      })
    })

    it("sweep (B120-03): double run escalates once; a case intake moved on meanwhile is left alone", async () => {
      const make = async () => {
        const c1 = jest
          .spyOn(SupportModuleService.prototype, "recordClassification")
          .mockRejectedValue(new Error("boom"))
        const c2 = jest
          .spyOn(SupportModuleService.prototype, "escalateCase")
          .mockRejectedValue(new Error("boom"))
        try {
          const r = await post("/cases", {
            language: "en",
            channel: "email",
            body: "Where is my order?",
          })
          expect(r.data.case.status).toBe("new")
          return r.data.case.id as string
        } finally {
          c1.mockRestore()
          c2.mockRestore()
        }
      }
      const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      const events = async (id: string) =>
        (
          await pg.raw(
            `select count(*)::int as n from "support_case_event" where "case_id" = ? and "type" = 'escalated'`,
            [id]
          )
        ).rows[0].n as number
      const svc = container.resolve<SupportModuleService>(SUPPORT_MODULE)
      const actor = { type: "system", id: "support_intake_sweep" } as const
      // Double run: the second sweep finds nothing left in `new`.
      const a = await make()
      await svc.escalateStaleNewCases(-60_000, 500, actor)
      await svc.escalateStaleNewCases(-60_000, 500, actor)
      expect((await get(`/cases/${a}`)).data.case.status).toBe("escalated")
      expect(await events(a)).toBe(1)
      // Race: intake classifies the case after the sweep read it as `new`.
      const b = await make()
      const proto = SupportModuleService.prototype as unknown as {
        lockCase: (...args: unknown[]) => Promise<unknown>
      }
      const original = proto.lockCase
      const spy = jest
        .spyOn(proto, "lockCase")
        .mockImplementation(async function (this: unknown, ...args) {
          if (args[2] === b) {
            await pg.raw(
              `update "support_case" set "status" = 'open' where "id" = ?`,
              [b]
            )
          }
          return original.apply(this, args)
        })
      try {
        await svc.escalateStaleNewCases(-60_000, 500, actor)
      } finally {
        spy.mockRestore()
      }
      expect((await get(`/cases/${b}`)).data.case.status).toBe("open")
      expect(await events(b)).toBe(0)
    })

    it("resolve and close: audited, idempotent, store scoped, 409 on invalid transition", async () => {
      const id = await newCase("Where is my order? It has not arrived yet.")
      expect((await post(`/cases/${id}/resolve`, {}, storeB)).status).toBe(404)
      expect(
        (await post(`/cases/${id}/resolve`, {}, storeA, apiKey)).status
      ).toBe(403)
      const a = await post(`/cases/${id}/resolve`)
      expect([a.status, a.data.case.status]).toEqual([200, "resolved"])
      const b = await post(`/cases/${id}/resolve`)
      expect([b.status, b.data.case.status]).toEqual([200, "resolved"])
      const c = await post(`/cases/${id}/close`)
      expect([c.status, c.data.case.status]).toEqual([200, "closed"])
      expect((await post(`/cases/${id}/close`)).status).toBe(200)
      const bad = await post(`/cases/${id}/resolve`)
      expect([bad.status, bad.data.code]).toEqual([409, "invalid_transition"])
      const { rows } = await container
        .resolve(ContainerRegistrationKeys.PG_CONNECTION)
        .raw(
          `select "type", "actor_type" from "support_case_event" where "case_id" = ?`,
          [id]
        )
      const types = rows.map((e: { type: string }) => e.type)
      expect(types.filter((t: string) => t === "resolved")).toHaveLength(1)
      expect(types.filter((t: string) => t === "closed")).toHaveLength(1)
      expect(
        rows.find((e: { type: string }) => e.type === "closed").actor_type
      ).toBe("admin")
    })

    it("classifies deterministically and escalates", async () => {
      const id = await newCase(
        "This is unacceptable. I will file a complaint and call my lawyer."
      )
      const r = await post(`/cases/${id}/classify`)
      expect(r.status).toBe(200)
      expect(r.data.case).toMatchObject({
        category: "complaint",
        priority: "urgent",
        status: "escalated",
      })
      expect(r.data.case.escalation_reasons).toEqual(
        expect.arrayContaining(["complaint", "legal_threat"])
      )
      const m = await post(`/cases/${id}/escalate`, {
        reasons: ["manual_review"],
      })
      expect(m.data.case.escalation_reasons).toContain("manual_review")
    })

    it("an order number alone yields no order facts; a valid reference and token does", async () => {
      await approvedKnowledge(
        "order_status_help",
        "Orders are usually processed within two working days."
      )
      const id = await newCase(`Where is my order? The number is ${order.id}.`)
      await post(`/cases/${id}/classify`)
      const blind = await post(`/cases/${id}/drafts`)
      expect(blind.status).toBe(201)
      expect(blind.data.message.body).toContain("secure link")
      expect(blind.data.message.body).not.toContain(order.id)
      expect(
        blind.data.message.evidence_refs.some((r: string) =>
          r.startsWith("order:")
        )
      ).toBe(false)
      // The order id in place of the reference, and a wrong token, never verify.
      const byNumber = await post(`/cases/${id}/identity`, {
        order_ref: order.id,
        token: "guess",
      })
      expect(byNumber.data).toMatchObject({ verified: false })
      expect(byNumber.data.case.order_id).toBeNull()
      const wrong = await post(`/cases/${id}/identity`, {
        order_ref: order.ref,
        token: "x".repeat(43),
      })
      expect(wrong.data.verified).toBe(false)
      const good = await post(`/cases/${id}/identity`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect(good.status).toBe(200)
      expect(good.data).toMatchObject({
        verified: true,
        case: { identity_state: "verified_order_token", order_id: order.id },
      })
      expect(JSON.stringify(good.data)).not.toContain(order.token)
      const informed = await post(`/cases/${id}/drafts`)
      expect(informed.status).toBe(201)
      expect(informed.data.message.evidence_refs).toEqual(
        expect.arrayContaining([`order:${order.id}:status`])
      )
      expect(informed.data.message.body).toContain(
        "The current status of your order"
      )
      // M4: the draft after verification is another template variant, not a repeat.
      expect(informed.data.message.template_id).toBe(
        "tpl_order_status_en_order_v1"
      )
      expect(informed.data.case.escalation_reasons).not.toContain(
        "repeated_failure"
      )
      expect(informed.data.case.status).not.toBe("escalated")
      // F3: a wrong token on the now verified case answers false for this attempt.
      const again = await post(`/cases/${id}/identity`, {
        order_ref: order.ref,
        token: "y".repeat(43),
      })
      expect(again.data.verified).toBe(false)
      expect(again.data.case.identity_state).toBe("verified_order_token")
    })

    it("sender check (5.4 amendment): a sender who is not the order's customer escalates", async () => {
      const open = async (sender_email: string) => {
        const r = await post("/cases", {
          language: "en",
          channel: "email",
          body: "Where is my order?",
          sender_email,
        })
        expect(r.status).toBe(201)
        expect(JSON.stringify(r.data)).not.toContain(sender_email)
        expect(r.data.case.sender_matches_order).toBeNull()
        return r.data.case.id as string
      }
      const other = await open("someone.else@example.test")
      const mismatch = await post(`/cases/${other}/identity`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect(mismatch.data.verified).toBe(true)
      expect(mismatch.data.case).toMatchObject({
        status: "escalated",
        sender_matches_order: false,
      })
      expect(mismatch.data.case.escalation_reasons).toEqual([
        "identity_uncertain",
      ])
      expect(JSON.stringify(mismatch.data)).not.toContain("sender_email_hash")
      // IR-W2-27 M3: a mismatch escalates but does not lock identity checks.
      const retry = await post(`/cases/${other}/identity`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect(retry.status).toBe(200)
      expect(retry.data.case.sender_matches_order).toBe(false)

      const same = await open("  Guest@Example.test ")
      const match = await post(`/cases/${same}/identity`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect(match.data.case).toMatchObject({ sender_matches_order: true })
      expect(match.data.case.escalation_reasons).not.toContain(
        "identity_uncertain"
      )
      expect(
        (
          await post("/cases", {
            language: "en",
            channel: "email",
            body: "x",
            sender_email: "not-an-address",
          })
        ).status
      ).toBe(400)
    })

    it("a valid token for another store's order never verifies; the third failure escalates", async () => {
      const id = await newCase("Where is my order?", storeB)
      for (let i = 1; i <= 3; i++) {
        const r = await post(
          `/cases/${id}/identity`,
          { order_ref: order.ref, token: order.token },
          storeB
        )
        expect(r.data.verified).toBe(false)
        expect(r.data.case.identity_failures).toBe(i)
      }
      const c = (await get(`/cases/${id}`, storeB)).data.case
      expect(c).toMatchObject({
        status: "escalated",
        identity_state: "failed",
        order_id: null,
      })
      expect(c.escalation_reasons).toEqual(["identity_uncertain"])
      // L6: no further attempts once a person must handle it, even with a valid token.
      const locked = await post(
        `/cases/${id}/identity`,
        { order_ref: order.ref, token: order.token },
        storeB
      )
      expect([locked.status, locked.data.code]).toEqual([
        409,
        "identity_locked",
      ])
    })

    it("drafts need a classified case; an admin user approves; nothing is sent", async () => {
      await approvedKnowledge(
        "shipping_policy",
        "We ship to the Netherlands, Belgium and Germany."
      )
      const id = await newCase("What are the shipping costs to Belgium?")
      await post(`/cases/${id}/classify`)
      const d = await post(`/cases/${id}/drafts`)
      expect(d.status).toBe(201)
      expect(d.data.message).toMatchObject({
        direction: "outbound_draft",
        template_id: "tpl_shipping_en_basic_v1",
      })
      expect(d.data.message.body).toContain(
        "We ship to the Netherlands, Belgium and Germany."
      )
      const mid = d.data.message.id
      expect(
        (await post(`/cases/${id}/drafts/${mid}/approve`, {}, storeA, apiKey))
          .status
      ).toBe(403)
      expect(
        (await post(`/cases/${id}/drafts/${mid}/approve`, {}, storeA, ghost))
          .status
      ).toBe(403)
      expect(
        (await post(`/cases/${id}/drafts/${mid}/approve`, {}, storeB)).status
      ).toBe(404)
      // Four eyes (IR-W2-79 L1): the draft's author cannot approve it.
      expect((await post(`/cases/${id}/drafts/${mid}/approve`)).status).toBe(
        403
      )
      const a = await post(
        `/cases/${id}/drafts/${mid}/approve`,
        {},
        storeA,
        reviewer
      )
      expect(a.status).toBe(200)
      expect(a.data.message.direction).toBe("outbound_approved")
      expect(
        (await post(`/cases/${id}/drafts/${mid}/approve`, {}, storeA, reviewer))
          .status
      ).toBe(409)
      expect(
        (await post(`/cases/${id}/drafts/${mid}/reject`, { reason: "other" }))
          .status
      ).toBe(409)
      const events = (await get(`/cases/${id}`)).data.case.events.map(
        (e: any) => e.type
      )
      expect(events).toEqual([
        "created",
        "message_added",
        "classified",
        "classified",
        "draft_created",
        "draft_approved",
      ])
    })

    it("two rejected drafts escalate; API keys cannot reject", async () => {
      const id = await newCase("Which sizes does the jacket come in?")
      await post(`/cases/${id}/classify`)
      const d1 = (await post(`/cases/${id}/drafts`)).data.message.id
      expect(
        (
          await post(
            `/cases/${id}/drafts/${d1}/reject`,
            { reason: "inaccurate" },
            storeA,
            apiKey
          )
        ).status
      ).toBe(403)
      expect(
        (await post(`/cases/${id}/drafts/${d1}/reject`, { reason: "nope" }))
          .status
      ).toBe(400)
      expect(
        (
          await post(`/cases/${id}/drafts/${d1}/reject`, {
            reason: "inaccurate",
          })
        ).status
      ).toBe(200)
      const d2 = (await post(`/cases/${id}/drafts`)).data.message.id
      const r2 = await post(`/cases/${id}/drafts/${d2}/reject`, {
        reason: "incomplete",
      })
      expect(r2.data.case.status).toBe("escalated")
      expect(r2.data.case.escalation_reasons).toContain("repeated_failure")
    })

    it("refuses knowledge that would promise a refund (M3), so no draft can use it", async () => {
      const c = await post("/knowledge", {
        key: "refund_policy",
        language: "en",
        body: "We will refund you within one day.",
        source: "doc",
        owner: "lead",
        effective_from: "2026-01-01T00:00:00Z",
      })
      expect([c.status, c.data.code]).toEqual([409, "knowledge_prohibited"])
      const ok = await post("/knowledge", {
        key: "refund_policy",
        language: "en",
        body: "Refunds follow our refund policy after the return is checked. Questions: 020 1234567.",
        source: "doc",
        owner: "lead",
        effective_from: "2026-01-01T00:00:00Z",
      })
      expect(ok.status).toBe(201)
    })

    it("knowledge: drafts by anyone, approval and retirement by an admin user, store isolation", async () => {
      const body = {
        key: "return_policy",
        language: "en",
        body: "Returns within 14 days.",
        source: "doc",
        owner: "lead",
        effective_from: "2026-01-01T00:00:00Z",
      }
      const viaKey = await post("/knowledge", body, storeA, apiKey)
      expect(viaKey.status).toBe(201)
      expect(viaKey.data.item).toMatchObject({
        status: "draft",
        version: 1,
        store_id: storeA,
      })
      const v2 = await post("/knowledge", body)
      expect(v2.data.item.version).toBe(2)
      const global = await post("/knowledge", { ...body, all_stores: true })
      expect(global.data.item.store_id).toBeNull()
      const kid = viaKey.data.item.id
      expect(
        (await post(`/knowledge/${kid}/approve`, {}, storeA, apiKey)).status
      ).toBe(403)
      expect(
        (await post(`/knowledge/${kid}/retire`, {}, storeA, apiKey)).status
      ).toBe(403)
      expect((await post(`/knowledge/${kid}/approve`, {}, storeB)).status).toBe(
        404
      )
      const ap = await post(`/knowledge/${kid}/approve`)
      expect(ap.data.item).toMatchObject({ status: "approved" })
      expect((await post(`/knowledge/${kid}/approve`)).status).toBe(409)
      expect((await post(`/knowledge/${kid}/retire`)).data.item.status).toBe(
        "retired"
      )
      const listB = await get("/knowledge", storeB)
      expect(listB.data.items.map((i: any) => i.id)).toEqual([
        global.data.item.id,
      ])
      expect(
        (await get("/knowledge?status=draft&language=en&key=return_policy"))
          .data.count
      ).toBe(2)
      expect(
        (
          await post("/knowledge", {
            ...body,
            review_by: "2025-01-01T00:00:00Z",
          })
        ).status
      ).toBe(400)
      expect(
        (await post("/knowledge", { ...body, key: "Bad Key" })).status
      ).toBe(400)
    })

    it("analytics: store-scoped counts with no text, and a bounded window", async () => {
      await newCase("Where is my order? Call me on 0612345678.")
      await newCase("Do you ship to Belgium?")
      await newCase("Waar is mijn bestelling?", storeB, "nl")
      expect((await get("/analytics", null)).status).toBe(400)
      const r = await get("/analytics")
      expect(r.status).toBe(200)
      expect(r.data.analytics.cases_total).toMatchObject({
        value: 2,
        label: "actual",
      })
      expect(JSON.stringify(r.data)).not.toMatch(/0612345678|scase_|Belgium/)
      expect(
        (await get("/analytics", storeB)).data.analytics.cases_total.value
      ).toBe(1)
      const past = await get(
        "/analytics?from=2020-01-01T00:00:00Z&to=2020-02-01T00:00:00Z"
      )
      expect(past.status).toBe(200)
      expect(past.data.analytics.cases_total.value ?? 0).toBe(0)
      for (const q of [
        "?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z",
        "?from=2020-01-01T00:00:00Z&to=2026-01-01T00:00:00Z",
        "?from=yesterday",
        "?store_id=x",
      ])
        expect((await get(`/analytics${q}`)).status).toBe(400)
    })
  },
})
