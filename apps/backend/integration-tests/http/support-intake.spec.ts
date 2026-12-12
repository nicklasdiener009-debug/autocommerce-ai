import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"
import { SUPPORT_MODULE } from "../../src/modules/support"
import type SupportModuleService from "../../src/modules/support/service"
import {
  resetTestAckOutbox,
  testAckOutbox,
} from "../../src/lib/support-intake/ack"
import { loadSupportAnalytics } from "../../src/lib/support/analytics"

/**
 * AG-010-02 storefront support intake and privacy requests, end to end:
 * the publishable key decides the store, per-IP and per-address limits,
 * honeypot, body size limit, no enumeration of orders or addresses, the
 * acknowledgement stays behind the bound governance port (level 0: not
 * sent), privacy requests verified only by a guest order token, admin-user
 * decisions (API keys 403), store isolation, contact erasure that never
 * touches the order. All data is synthetic.
 */

applyTestEnv()
process.env.SUPPORT_ADMIN_RATE_LIMIT = "1000"
process.env.PRIVACY_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "1000"
process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)

const CONTACT = "/store/ac/support/contact"
const PRIVACY = "/admin/ac/privacy-requests"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let storeA = ""
    let storeB = ""
    let keyA = ""
    let keyB = ""
    let keyAB = ""
    let order = { id: "", ref: "", token: "", email: "" }
    let orderSeq = 0
    let ipSeq = 0
    let mailSeq = 0
    const ok = { validateStatus: () => true }

    const nextIp = () => `198.51.100.${(++ipSeq % 250) + 1}`
    const mail = () => `intake${++mailSeq}@example.test`
    const contact = (
      body: Record<string, unknown>,
      key = keyA,
      ip = nextIp()
    ) =>
      api.post(CONTACT, body, {
        ...ok,
        headers: { "x-publishable-api-key": key, "x-forwarded-for": ip },
      })
    const question = (over: Record<string, unknown> = {}) => ({
      email: mail(),
      language: "en",
      message: "Synthetic question about a parcel",
      ...over,
    })
    const as = (auth: { headers: Record<string, string> }, store: string) => ({
      ...ok,
      headers: { ...auth.headers, "x-ac-store-id": store },
    })
    const aget = (p: string, store = storeA, auth = admin) =>
      api.get(`${PRIVACY}${p}`, as(auth, store))
    const apost = (
      p: string,
      body: unknown = {},
      store = storeA,
      auth = admin
    ) => api.post(`${PRIVACY}${p}`, body, as(auth, store))
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const caseCount = async (store: string) =>
      Number(
        (
          await pg().raw(
            `select count(*)::int as n from support_case where store_id = ?`,
            [store]
          )
        ).rows[0].n
      )
    const contactsOf = async (email: string) =>
      (
        await pg().raw(
          `select * from intake_contact where email = ? order by created_at`,
          [email]
        )
      ).rows

    async function createKey(title: string, channels: string[]) {
      const { result } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title, type: "publishable", created_by: "" }] },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: channels },
      })
      return result[0].token
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "privacy-routes@example.test" })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "privacy test key",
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
        .createSalesChannels([{ name: "Intake A" }, { name: "Intake B" }])
      storeA = channels[0].id
      storeB = channels[1].id
      keyA = await createKey("intake A", [storeA])
      keyB = await createKey("intake B", [storeB])
      keyAB = await createKey("intake AB", [storeA, storeB])
    })

    beforeEach(async () => {
      resetTestAckOutbox()
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: storeA })
      const orderEmail = `guest-order${++orderSeq}@example.test`
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: storeA,
        email: orderEmail,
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
        email: orderEmail,
      }
    })

    it("opens a case in the key's store; the acknowledgement stays behind governance", async () => {
      const beforeA = await caseCount(storeA)
      const beforeB = await caseCount(storeB)
      const body = question({ language: "nl", market: "nl" })
      const r = await contact(body)
      expect([r.status, r.data]).toEqual([202, { status: "received" }])
      expect(await caseCount(storeA)).toBe(beforeA + 1)
      expect(await caseCount(storeB)).toBe(beforeB)
      const [c] = await contactsOf(body.email)
      expect(c).toMatchObject({
        store_id: storeA,
        language: "nl",
        ack_status: "not_sent",
        // The governance module is bound; customer_message.send is level 0.
        ack_reason: "governance_denied",
      })
      expect(c.email_hash).toMatch(/^[a-f0-9]{64}$/)
      expect(testAckOutbox).toHaveLength(0)
      // The case holds the message, channel contact_form, no address.
      const kase = await container
        .resolve<SupportModuleService>(SUPPORT_MODULE)
        .getCase(storeA, c.case_id)
      expect(kase).toMatchObject({
        channel: "contact_form",
        market: "nl",
        language: "nl",
      })
      expect(kase.messages[0]).toMatchObject({
        direction: "inbound",
        body: "Synthetic question about a parcel",
      })
      expect(JSON.stringify(kase)).not.toContain(body.email)
      // Store B's key creates in store B.
      const rb = await contact(question(), keyB)
      expect(rb.status).toBe(202)
      expect(await caseCount(storeB)).toBe(beforeB + 1)
    })

    it("never tells whether an order, a token or an address exists", async () => {
      const answers = await Promise.all([
        contact(question({ order_ref: order.ref, token: order.token })),
        contact(question({ order_ref: order.ref, token: "wrong-token-value" })),
        contact(question({ order_ref: "UNKNOWNREF0000000000", token: "x" })),
        contact(question({ email: order.email })),
        contact(
          question({
            topic: "privacy_request",
            privacy_kind: "access",
            order_ref: order.ref,
            token: order.token,
          })
        ),
        contact(question({ topic: "privacy_request", privacy_kind: "access" })),
      ])
      for (const a of answers)
        expect([a.status, a.data]).toEqual([202, { status: "received" }])
      // Identity is recorded on the case only for the valid token.
      const states = (
        await pg().raw(
          `select identity_state, order_id from support_case where store_id = ? order by created_at desc limit 6`,
          [storeA]
        )
      ).rows
      expect(
        states.filter((s: any) => s.identity_state === "verified_order_token")
      ).toHaveLength(2)
      expect(
        states.filter((s: any) => s.identity_state === "failed")
      ).toHaveLength(2)
    })

    it("an order of store A never verifies through store B's key", async () => {
      const body = question({
        topic: "privacy_request",
        privacy_kind: "access",
        order_ref: order.ref,
        token: order.token,
      })
      expect((await contact(body, keyB)).status).toBe(202)
      const [c] = await contactsOf(body.email)
      expect(c.store_id).toBe(storeB)
      const list = await aget("", storeB)
      const req = list.data.requests.find((x: any) => x.contact_id === c.id)
      expect(req).toMatchObject({
        status: "received",
        identity_state: "failed",
        order_id: null,
      })
    })

    it("silently drops a filled honeypot", async () => {
      const before = await caseCount(storeA)
      const body = question({ website: "http://spam.example" })
      const r = await contact(body)
      expect([r.status, r.data]).toEqual([202, { status: "received" }])
      expect(await caseCount(storeA)).toBe(before)
      expect(await contactsOf(body.email)).toHaveLength(0)
    })

    it("needs a key of exactly one store and a valid, small body", async () => {
      const multi = await contact(question(), keyAB)
      expect([multi.status, multi.data.code]).toEqual([
        400,
        "store_scope_required",
      ])
      const none = await api.post(CONTACT, question(), ok)
      expect(none.status).toBe(400)
      const bad = await contact({ ...question(), email: "not-an-address" })
      expect([bad.status, bad.data.code]).toEqual([400, "invalid_request"])
      const extra = await contact({ ...question(), admin: true })
      expect(extra.status).toBe(400)
      const huge = await contact({ ...question(), message: "x".repeat(40_000) })
      expect(huge.status).toBe(413)
    })

    it("limits per IP and per address hash (429 with Retry-After)", async () => {
      process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "2"
      process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "2"
      try {
        const ip = "203.0.113.200"
        expect((await contact(question(), keyA, ip)).status).toBe(202)
        expect((await contact({}, keyA, ip)).status).toBe(400)
        const limited = await contact(question(), keyA, ip)
        expect([limited.status, limited.data.code]).toEqual([
          429,
          "rate_limited",
        ])
        expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0)

        const email = mail()
        expect((await contact(question({ email }))).status).toBe(202)
        expect(
          (await contact(question({ email: email.toUpperCase() }))).status
        ).toBe(202)
        const third = await contact(question({ email: ` ${email} ` }))
        expect(third.status).toBe(429)
      } finally {
        process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "1000"
        process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "1000"
      }
    })

    it("deletion: verified by token and matching address, admin-user decisions, contact erased, order kept", async () => {
      // The requester is the order's own address, in another letter case.
      const email = order.email
      // An earlier question from the same address in the same store.
      await contact(question({ email }))
      await contact(
        question({
          email: email.toUpperCase(),
          topic: "privacy_request",
          privacy_kind: "deletion",
          order_ref: order.ref,
          token: order.token,
        })
      )
      const [first, second] = await contactsOf(email)
      const list = await aget("?status=verified")
      expect(list.status).toBe(200)
      const req = list.data.requests.find(
        (x: any) => x.contact_id === second.id
      )
      expect(req).toMatchObject({
        kind: "deletion",
        identity_state: "verified_order_token",
        order_id: order.id,
      })
      expect(
        new Date(req.due_at).getTime() - new Date(req.received_at).getTime()
      ).toBe(30 * 86_400_000)
      // API keys cannot decide or verify (SEC-0915-23).
      for (const p of ["start", "export", "complete", "reject", "verify"])
        expect(
          (await apost(`/${req.id}/${p}`, {}, storeA, apiKey)).status
        ).toBe(403)
      expect((await apost(`/${req.id}/start`, {}, storeB)).status).toBe(404)
      expect((await apost(`/${req.id}/start`)).data.request.status).toBe(
        "in_progress"
      )
      // IR-W2-50 F1: a case an admin recorded manually with the address.
      const support = container.resolve<SupportModuleService>(SUPPORT_MODULE)
      const manual = await support.createCase(
        storeA,
        {
          market: "nl",
          language: "en",
          channel: "email",
          body: "Synthetic manual case, phone 0600000000",
          sender_email: email.toUpperCase(),
        },
        { type: "admin", id: "user_test" }
      )
      const done = await apost(`/${req.id}/complete`, {
        resolution: "contact_data_erased",
      })
      expect(done.status).toBe(200)
      expect(done.data.request).toMatchObject({
        status: "completed",
        resolution: "contact_data_erased",
      })
      expect(done.data.request.retention_note).toContain(
        "never deleted automatically"
      )
      for (const c of [first, second]) {
        const [row] = (
          await pg().raw(`select * from intake_contact where id = ?`, [c.id])
        ).rows
        expect([row.email, row.email_hash]).toEqual([null, null])
        expect(row.erased_at).not.toBeNull()
      }
      // SEC-W2-05: the requester's inbound message bodies are redacted too.
      const bodies = (
        await pg().raw(
          `select "body" from "support_message" where "case_id" in (?, ?) and "direction" = 'inbound'`,
          [first.case_id, second.case_id]
        )
      ).rows.map((r: { body: string }) => r.body)
      expect(bodies.length).toBeGreaterThan(0)
      expect(new Set(bodies)).toEqual(new Set(["[redacted]"]))
      expect(done.data.request.retention_note).toContain("redacted")
      const manualRows = (
        await pg().raw(
          `select m."body", c."sender_email_hash" from "support_message" m join "support_case" c on c."id" = m."case_id" where c."id" = ? and m."direction" = 'inbound'`,
          [manual.id]
        )
      ).rows
      expect(manualRows).toHaveLength(1)
      expect(manualRows[0]).toEqual({
        body: "[redacted]",
        sender_email_hash: null,
      })
      const [kept] = await container
        .resolve(Modules.ORDER)
        .listOrders({ id: order.id })
      expect(kept.email).toBe(order.email)
      const again = await apost(`/${req.id}/reject`, { reason: "duplicate" })
      expect([again.status, again.data.code]).toEqual([409, "request_closed"])
    })

    it("access: admin-recorded request, admin verification, export on request, isolation", async () => {
      const email = order.email
      const created = await apost("", {
        kind: "access",
        email,
        language: "de",
        details: "Bitte senden Sie mir meine Daten (synthetisch).",
      })
      expect(created.status).toBe(201)
      const id = created.data.request.id
      expect(created.data.request).toMatchObject({
        status: "received",
        language: "de",
      })
      expect((await aget(`/${id}`, storeB)).status).toBe(404)
      expect(
        (await aget("", storeB)).data.requests.map((r: any) => r.id)
      ).not.toContain(id)
      expect(
        (
          await apost(
            `/${id}/verify`,
            { order_ref: order.ref, token: order.token },
            storeB
          )
        ).status
      ).toBe(404)

      const wrong = await apost(`/${id}/verify`, {
        order_ref: order.ref,
        token: "nope",
      })
      expect([wrong.status, wrong.data.verified]).toEqual([200, false])
      expect(JSON.stringify(wrong.data)).not.toContain("nope")
      expect((await apost(`/${id}/start`)).data.code).toBe("invalid_transition")
      const right = await apost(`/${id}/verify`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect([right.data.verified, right.data.request.status]).toEqual([
        true,
        "verified",
      ])
      await apost(`/${id}/start`)
      expect(
        (await apost(`/${id}/complete`, { resolution: "export_provided" })).data
          .code
      ).toBe("export_missing")
      const ex = await apost(`/${id}/export`)
      expect(ex.status).toBe(200)
      expect(ex.data.export.contacts.map((c: any) => c.email)).toEqual([email])
      expect(
        ex.data.export.support_cases[0].inbound_messages[0].body
      ).toContain("meine Daten")
      expect(ex.data.export.order).toMatchObject({ order_id: order.id })
      expect(ex.data.export.privacy_requests.map((r: any) => r.id)).toContain(
        id
      )
      expect(Array.isArray(ex.data.export.consent_records)).toBe(true)
      expect(ex.data.export.order.fields_held_in_medusa).toContain(
        "shipping_address"
      )
      expect(
        (await apost(`/${id}/complete`, { resolution: "export_provided" })).data
          .request.status
      ).toBe("completed")
      const read = await aget(`/${id}`)
      expect(read.data.request.events.map((e: any) => e.type)).toEqual([
        "received",
        "identity_failed",
        "identity_verified",
        "started",
        "export_generated",
        "completed",
      ])
      // History never holds the address or the token.
      expect(JSON.stringify(read.data.request.events)).not.toContain(email)
      expect(JSON.stringify(read.data.request.events)).not.toContain(
        order.token
      )
    })

    it("correction and reject; list filters and validation", async () => {
      const email = order.email
      await contact(
        question({
          email,
          topic: "privacy_request",
          privacy_kind: "correction",
          order_ref: order.ref,
          token: order.token,
        })
      )
      const [c] = await contactsOf(email)
      const req = (await aget("?kind=correction&limit=100")).data.requests.find(
        (x: any) => x.contact_id === c.id
      )
      await apost(`/${req.id}/start`)
      const fixed = await apost(`/${req.id}/complete`, {
        resolution: "corrected",
        corrected_email: "Fixed@Example.test",
      })
      expect(fixed.data.request.resolution).toBe("corrected")
      const [row] = (
        await pg().raw(`select * from intake_contact where id = ?`, [c.id])
      ).rows
      expect(row.email).toBe("fixed@example.test")

      await contact(
        question({
          email: mail(),
          topic: "privacy_request",
          privacy_kind: "access",
        })
      )
      const open = (await aget("?status=received&limit=100")).data.requests[0]
      const rej = await apost(`/${open.id}/reject`, {
        reason: "identity_not_verified",
      })
      expect(rej.data.request).toMatchObject({
        status: "rejected",
        reject_reason: "identity_not_verified",
      })
      expect((await aget("?overdue=true")).status).toBe(200)
      expect((await aget("?status=bogus")).status).toBe(400)
      expect((await aget("", "sc_missing")).status).toBe(404)
      expect((await aget("/bad%20id")).status).toBe(404)
      expect((await apost("/preq_missing/start")).status).toBe(404)
      expect(
        (await apost(`/${open.id}/reject`, { reason: "because" })).status
      ).toBe(400)
    })

    it("a valid token never verifies another address (IR-W2-01 HIGH-1)", async () => {
      // The victim wrote in earlier; the attacker holds a cheap order of their own.
      const victim = mail()
      await contact(
        question({ email: victim, message: "Victim's synthetic message" })
      )
      for (const kind of ["access", "deletion", "correction"]) {
        const r = await contact(
          question({
            email: victim,
            topic: "privacy_request",
            privacy_kind: kind,
            order_ref: order.ref,
            token: order.token,
          })
        )
        // Same answer as every other request.
        expect([r.status, r.data]).toEqual([202, { status: "received" }])
      }
      const rows = await contactsOf(victim)
      const ids = rows.map((c: any) => c.id)
      const reqs = (await aget("?limit=100")).data.requests.filter((x: any) =>
        ids.includes(x.contact_id)
      )
      expect(reqs).toHaveLength(3)
      for (const req of reqs) {
        expect(req).toMatchObject({
          status: "received",
          identity_state: "failed",
          order_id: null,
        })
        // Nothing can start, so no export, erasure or correction can run.
        expect((await apost(`/${req.id}/start`)).data.code).toBe(
          "invalid_transition"
        )
        expect((await apost(`/${req.id}/export`)).data.code).toBe(
          "not_in_progress"
        )
        expect(
          (
            await apost(`/${req.id}/complete`, {
              resolution: "contact_data_erased",
            })
          ).status
        ).toBe(409)
      }
      for (const row of await contactsOf(victim))
        expect(row.erased_at).toBeNull()

      // The admin verify route applies the same rule.
      const created = await apost("", {
        kind: "access",
        email: victim,
        language: "en",
        details: "Synthetic request using someone else's address.",
      })
      const v = await apost(`/${created.data.request.id}/verify`, {
        order_ref: order.ref,
        token: order.token,
      })
      expect([v.status, v.data.verified]).toEqual([200, false])
      expect(v.data.request.identity_state).toBe("failed")
    })

    it("an export lists only the verified address's contacts", async () => {
      const other = mail()
      await contact(question({ email: other }))
      await contact(question({ email: order.email }))
      await contact(
        question({
          email: order.email,
          topic: "privacy_request",
          privacy_kind: "access",
          order_ref: order.ref,
          token: order.token,
        })
      )
      const own = await contactsOf(order.email)
      const req = (await aget("?status=verified&limit=100")).data.requests.find(
        (x: any) => x.contact_id === own[own.length - 1].id
      )
      await apost(`/${req.id}/start`)
      const ex = await apost(`/${req.id}/export`)
      const emails = ex.data.export.contacts.map((c: any) => c.email)
      expect(emails).toEqual([order.email, order.email])
      expect(JSON.stringify(ex.data)).not.toContain(other)
    })

    it("admin routes answer 503 when the address key is missing outside development", async () => {
      const saved = process.env.AC_ENVIRONMENT
      process.env.AC_ENVIRONMENT = "staging"
      try {
        const c = await apost("", {
          kind: "access",
          email: mail(),
          language: "en",
          details: "Synthetic",
        })
        expect([c.status, c.data.code]).toEqual([503, "hash_key_missing"])
        const v = await apost("/preq_any/verify", {
          order_ref: order.ref,
          token: order.token,
        })
        expect([v.status, v.data.code]).toEqual([503, "hash_key_missing"])
        const k = await apost("/preq_any/complete", {
          resolution: "corrected",
          corrected_email: "x@example.test",
        })
        expect([k.status, k.data.code]).toEqual([503, "hash_key_missing"])
      } finally {
        if (saved === undefined) delete process.env.AC_ENVIRONMENT
        else process.env.AC_ENVIRONMENT = saved
      }
    })

    it("support analytics read the real support service for one store", async () => {
      await contact(question({ language: "de" }))
      const out = await loadSupportAnalytics(
        container.resolve<SupportModuleService>(SUPPORT_MODULE) as any,
        storeA,
        {
          from: new Date(Date.now() - 3_600_000),
          to: new Date(Date.now() + 60_000),
        }
      )
      expect(out.cases_total.label).toBe("actual")
      expect(out.cases_total.value).toBe(await caseCount(storeA))
      expect(
        out.volume_by_language.rows.find((r) => r.key === "de")?.count
      ).toBeGreaterThan(0)
      expect(JSON.stringify(out)).not.toContain("@example.test")
      expect(JSON.stringify(out)).not.toContain(storeA)
    })
  },
})
