import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import { AC_NOTIFICATIONS_MODULE } from "../../src/modules/notifications"
import { dispatchDeps } from "../../src/modules/notifications/container"
import { runDueDispatches } from "../../src/modules/notifications/dispatch"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch/setup"
import { PRIVACY_COMPLETED } from "../../src/modules/notifications/templates/customer"

/**
 * AG-013-12: customer e-mails sent on events, end to end on the mock (memory)
 * outbox: privacy request completed (event, duplicate event, governance
 * pause) and the newsletter double opt-in link. No live transport.
 */

applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.MARKETING_ADMIN_RATE_LIMIT = "100000"
process.env.STOREFRONT_URL = "https://wrong-global.example.test"
jest.setTimeout(240 * 1000)

const PRIVACY = "/admin/ac/privacy-requests"
const MARKETING = "/admin/ac/marketing"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let store = ""
    let profileId = ""
    let channelNoStore = ""
    let orderSeq = 0
    const ok = { validateStatus: () => true }
    const h = () => ({
      ...ok,
      headers: { ...admin.headers, "x-ac-store-id": store },
    })
    const bus = () => container.resolve(Modules.EVENT_BUS) as any
    const mailTo = (template: string) =>
      memoryOutbox.filter((m) => m.template === template)
    const dispatches = async () =>
      (
        container.resolve(AC_NOTIFICATIONS_MODULE) as any
      ).listNotificationDispatches({})
    const settle = async (n = 20) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 150))
    }

    async function orderForAccess() {
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: store })
      const email = `wiring-order${++orderSeq}@example.test`
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store,
        email,
        items: [{ title: "Synthetic item", quantity: 1, unit_price: 1000 }],
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: created.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await (
        container.resolve(ORDER_ACCESS_MODULE) as any
      ).issueAccess(cart.id)
      return {
        email,
        ref: access.order_ref as string,
        token: access.access_token as string,
      }
    }

    async function privacyRequest(language: "nl" | "de") {
      const o = await orderForAccess()
      const created = await api.post(
        PRIVACY,
        { kind: "access", email: o.email, language, details: "synthetic" },
        h()
      )
      expect(created.status).toBe(201)
      const id = created.data.request.id as string
      await api.post(
        `${PRIVACY}/${id}/verify`,
        { order_ref: o.ref, token: o.token },
        h()
      )
      await api.post(`${PRIVACY}/${id}/start`, {}, h())
      await api.post(`${PRIVACY}/${id}/export`, {}, h())
      return { id, email: o.email }
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "wiring@example.test" })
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
      const [sc] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Wiring A" }])
      store = sc.id
      const [sc2] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Wiring no store" }])
      channelNoStore = sc2.id
      const { store: profile } = await (
        container.resolve(STORE_LAUNCH_MODULE) as any
      ).insertStoreProfile({
        sales_channel_id: store,
        publishable_key_id: "apk_wiring",
        price_list_id: "pl_wiring",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://shop.example.test",
      })
      profileId = profile.id
    })
    beforeEach(() => resetOutbox())

    it("privacy completed: one e-mail to the stored contact, a replayed event sends once", async () => {
      const { id, email } = await privacyRequest("de")
      const done = await api.post(
        `${PRIVACY}/${id}/complete`,
        { resolution: "export_provided" },
        h()
      )
      expect(done.data.request.status).toBe("completed")
      await settle()
      const sent = mailTo(PRIVACY_COMPLETED)
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe(email)
      expect(sent[0].html).toContain('lang="de"')
      await bus().emit({
        name: "ac.privacy.completed",
        data: { store_id: store, request_id: id },
      })
      await settle()
      expect(mailTo(PRIVACY_COMPLETED)).toHaveLength(1)
      const rows = (await dispatches()).filter(
        (d: any) => d.template === PRIVACY_COMPLETED
      )
      expect(rows.map((r: any) => r.status)).toEqual(["sent"])
    })

    it("a customer_messages pause defers it without using attempts; lifted, the job sends it once", async () => {
      const gov = container.resolve("governance") as any
      const actor = { type: "admin", id: "user_wiring_pause" }
      await gov.setPause(
        { scope: "customer_messages", reason: "incident" },
        actor
      )
      let lifted = false
      try {
        const { id } = await privacyRequest("nl")
        await api.post(
          `${PRIVACY}/${id}/complete`,
          { resolution: "export_provided" },
          h()
        )
        await settle()
        expect(mailTo(PRIVACY_COMPLETED)).toHaveLength(0)
        const row = (await dispatches()).find(
          (d: any) =>
            d.template === PRIVACY_COMPLETED &&
            d.subject_id === `${store}:${id}`
        )
        expect(row).toMatchObject({
          status: "retry",
          last_error: "paused",
          attempts: 0,
        })
        await gov.liftPause(
          { scope: "customer_messages", reason: "resolved" },
          actor
        )
        lifted = true
        await (
          container.resolve(AC_NOTIFICATIONS_MODULE) as any
        ).updateNotificationDispatches({
          id: row.id,
          next_attempt_at: new Date(Date.now() - 1000),
        })
        await runDueDispatches(dispatchDeps(container))
        expect(mailTo(PRIVACY_COMPLETED)).toHaveLength(1)
      } finally {
        if (!lifted)
          await gov
            .liftPause(
              { scope: "customer_messages", reason: "resolved" },
              actor
            )
            .catch(() => undefined)
      }
    })

    it("newsletter signup sends the double opt-in link (https, store + subject + token), never stores the address", async () => {
      const address = "newsletter-wiring@example.test"
      const res = await api.post(
        `${MARKETING}/consent/signups`,
        { address, source: "signup_form", evidence_ref: "form_v1" },
        h()
      )
      expect(res.status).toBe(201)
      expect(JSON.stringify(res.data)).not.toContain(address)
      const sent = mailTo("newsletter-confirm")
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe(address)
      const link =
        /https:\/\/shop\.example\.test\/nl\/newsletter\/confirm\?[^\s"<]+/.exec(
          sent[0].text
        )?.[0]
      expect(link).toBeTruthy()
      // Redaction: the stored notification keeps neither the address nor the token.
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const rows = (
        await pg.raw(
          `select "to", data::text as data, idempotency_key from notification where template = 'newsletter-confirm'`
        )
      ).rows
      expect(rows.length).toBeGreaterThan(0)
      const tokenValue = new URL(link!).searchParams.get("token")!
      for (const r of rows) {
        expect(r.to).toBe("redacted")
        expect(r.data).toBe("{}")
        expect(r.idempotency_key).not.toContain(tokenValue.slice(0, 12))
      }
      const u = new URL(link!)
      expect(u.searchParams.get("store")).toBe(store)
      expect(u.searchParams.get("subject")).toBe(res.data.subject_key)
      expect(u.searchParams.get("token")!.length).toBeGreaterThanOrEqual(16)
      // A second request replaces the pending token: one fresh link, no duplicate of the old one.
      await api.post(
        `${MARKETING}/consent/signups`,
        { address, source: "signup_form", evidence_ref: "form_v1" },
        h()
      )
      const again = mailTo("newsletter-confirm")
      expect(again).toHaveLength(2)
      expect(again[1].text).not.toBe(again[0].text)
    })

    it("newsletter: an unknown store sends nothing; a store pause drops the send (real governance)", async () => {
      const res = await api.post(
        `${MARKETING}/consent/signups`,
        {
          address: "nostore@example.test",
          source: "signup_form",
          evidence_ref: "form_v1",
        },
        {
          ...ok,
          headers: { ...admin.headers, "x-ac-store-id": channelNoStore },
        }
      )
      expect(res.status).toBe(201)
      expect(mailTo("newsletter-confirm")).toHaveLength(0)
      const gov = container.resolve("governance") as any
      const actor = { type: "admin", id: "user_wiring_store_pause" }
      const input = { scope: "store", target: profileId, reason: "incident" }
      await gov.setPause(input, actor)
      try {
        await api.post(
          `${MARKETING}/consent/signups`,
          {
            address: "paused-store@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          },
          h()
        )
        expect(mailTo("newsletter-confirm")).toHaveLength(0)
      } finally {
        await gov.liftPause({ ...input, reason: "resolved" }, actor)
      }
    })

    it("privacy: a store-level pause defers the mail (real governance)", async () => {
      const gov = container.resolve("governance") as any
      const actor = { type: "admin", id: "user_wiring_store_pause2" }
      const input = { scope: "store", target: profileId, reason: "incident" }
      await gov.setPause(input, actor)
      try {
        const { id } = await privacyRequest("nl")
        await api.post(
          `${PRIVACY}/${id}/complete`,
          { resolution: "export_provided" },
          h()
        )
        await settle()
        expect(mailTo(PRIVACY_COMPLETED)).toHaveLength(0)
        const row = (await dispatches()).find(
          (d: any) => d.subject_id === `${store}:${id}`
        )
        expect(row).toMatchObject({
          status: "retry",
          last_error: "paused",
          attempts: 0,
        })
      } finally {
        await gov.liftPause({ ...input, reason: "resolved" }, actor)
      }
    })

    it("a lost event is not a lost mail: the dispatch row exists before the emit", async () => {
      const { id } = await privacyRequest("nl")
      const bus = container.resolve(Modules.EVENT_BUS) as any
      const orig = bus.emit.bind(bus)
      bus.emit = async () => {
        throw new Error("bus down")
      }
      try {
        await api.post(
          `${PRIVACY}/${id}/complete`,
          { resolution: "export_provided" },
          h()
        )
      } finally {
        bus.emit = orig
      }
      await settle()
      const row = (await dispatches()).find(
        (d: any) => d.subject_id === `${store}:${id}`
      )
      expect(row).toBeTruthy()
      await runDueDispatches(dispatchDeps(container))
      expect(mailTo(PRIVACY_COMPLETED)).toHaveLength(1)
    })
  },
})
