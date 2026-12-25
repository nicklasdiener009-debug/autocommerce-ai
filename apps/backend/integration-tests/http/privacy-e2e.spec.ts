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

import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import type FinanceLedgerModuleService from "../../src/modules/finance-ledger/service"
import { MARKETING_OPS_MODULE } from "../../src/modules/marketing-ops"
import type MarketingOpsModuleService from "../../src/modules/marketing-ops/service"
import {
  consentHashKey,
  subjectKey,
  tokenHash,
} from "../../src/lib/marketing-ops/consent"
import { runRetention } from "../../src/jobs/data-retention"

/**
 * AG-011-06 privacy requests end to end over HTTP: a customer access request
 * and an erasure request walked through intake, verification, export,
 * completion and the retention job, then a scan of every table for the
 * requester's address. Legally required rows (order, finance ledger) must
 * stay and must not hold the address; everything else must not. Logs and
 * the acknowledgement notice are captured and checked. Synthetic data only.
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
/** Tables allowed to hold the address: legal bookkeeping (orders). */
const LEGAL_TABLES = new Set(["order"])

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let store = ""
    let key = ""
    let order = { id: "", ref: "", token: "", email: "" }
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const out: string[] = []
    let spies: jest.SpyInstance[] = []

    const as = () => ({
      ...ok,
      headers: { ...admin.headers, "x-ac-store-id": store },
    })
    const aget = (p: string) => api.get(`${PRIVACY}${p}`, as())
    const apost = (p: string, body: unknown = {}) =>
      api.post(`${PRIVACY}${p}`, body, as())
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const contact = (body: Record<string, unknown>) =>
      api.post(CONTACT, body, {
        ...ok,
        headers: {
          "x-publishable-api-key": key,
          "x-forwarded-for": `198.51.100.${(++ipSeq % 250) + 1}`,
        },
      })
    const captureLogs = () => {
      out.length = 0
      const grab = (chunk: unknown) => {
        out.push(String(chunk))
        return true
      }
      spies = [
        jest.spyOn(process.stdout, "write").mockImplementation(grab as any),
        jest.spyOn(process.stderr, "write").mockImplementation(grab as any),
      ]
    }
    const stopLogs = () => spies.forEach((s) => s.mockRestore())

    /** Tables (any schema "public") with a row whose text holds `needle`. */
    async function tablesHolding(needle: string): Promise<string[]> {
      const tables: string[] = (
        await pg().raw(
          `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`
        )
      ).rows.map((r: { table_name: string }) => r.table_name)
      const hits: string[] = []
      for (const t of tables) {
        const n = (
          await pg().raw(
            `select count(*)::int as n from "${t}" x where x::text ilike ?`,
            [`%${needle}%`]
          )
        ).rows[0].n
        if (n > 0) hits.push(t)
      }
      return hits.sort()
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "privacy-e2e-admin@example.test" })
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
      const channels = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Privacy e2e" }])
      store = channels[0].id
      const { result } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [{ title: "e2e", type: "publishable", created_by: "" }],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: [store] },
      })
      key = result[0].token
    })

    /** One customer: a paid-looking order, ledger rows, consent, support text. */
    async function seedCustomer(tag: string) {
      resetTestAckOutbox()
      const email = `e2e-${tag}-${Date.now()}@example.test`
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: store })
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store,
        email,
        shipping_address: {
          first_name: "Ada",
          last_name: "Synthetic",
          address_1: "1 Test Street",
          city: "Amsterdam",
          postal_code: "1000AA",
          country_code: "nl",
        },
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
        email,
      }
      const ledger = container.resolve<FinanceLedgerModuleService>(
        FINANCE_LEDGER_MODULE
      )
      for (const [i, kind, amount] of [
        [1, "customer_capture_ref", 1000],
        [2, "payment_fee", -30],
      ] as const)
        await ledger.record({
          store_id: store,
          order_id: created.id,
          kind,
          amount_minor: amount,
          currency: "eur",
          status: "confirmed",
          source: "simulation",
          source_ref: `e2e:${created.id}:${i}`,
          idempotency_key: `${store}:e2e:${created.id}:${i}`,
          occurred_at: new Date(),
          recorded_by: "system",
        })
      const hashKey = consentHashKey()!
      const subject = subjectKey(store, email, hashKey)
      await container
        .resolve<MarketingOpsModuleService>(MARKETING_OPS_MODULE)
        .consentStep(
          store,
          subject,
          "marketing_email",
          { kind: "request", token_hash: tokenHash(`tok-${tag}`) },
          { type: "system", id: "e2e" },
          "e2e_form"
        )
      return { email, subject }
    }

    const ledgerRows = async () =>
      (
        await pg().raw(
          `select id, kind, amount_minor, order_id, source_ref from financial_entry where order_id = ? order by id`,
          [order.id]
        )
      ).rows

    it("access request: intake, verification, export across orders, support, consent; no address in logs", async () => {
      const { email, subject } = await seedCustomer("access")
      captureLogs()
      let exp: any
      try {
        const res = await contact({
          email,
          language: "en",
          message: "Synthetic question about my parcel",
          topic: "privacy_request",
          privacy_kind: "access",
          order_ref: order.ref,
          token: order.token,
        })
        expect(res.status).toBeLessThan(300)
        const list = await aget("?status=verified&kind=access")
        const req = list.data.requests[0]
        expect(req).toMatchObject({
          kind: "access",
          identity_state: "verified_order_token",
          order_id: order.id,
        })
        expect((await apost(`/${req.id}/start`)).status).toBe(200)
        exp = await apost(`/${req.id}/export`)
        expect(exp.status).toBe(200)
        expect(
          (
            await apost(`/${req.id}/complete`, {
              resolution: "export_provided",
            })
          ).data.request.status
        ).toBe("completed")
      } finally {
        stopLogs()
      }
      const e = exp.data.export
      // The export covers every place that holds the requester's data.
      expect(e.contacts.map((c: any) => c.email)).toEqual([email])
      expect(e.support_cases[0].inbound_messages[0].body).toContain(
        "Synthetic question"
      )
      expect(e.order).toMatchObject({ order_id: order.id })
      expect(e.order.fields_held_in_medusa).toEqual(
        expect.arrayContaining(["email", "shipping_address"])
      )
      expect(e.consent_records).toHaveLength(1)
      expect(e.consent_records[0]).toMatchObject({
        purpose: "marketing_email",
        status: "pending",
      })
      expect(JSON.stringify(e.consent_records)).not.toContain(subject)
      expect(e.privacy_requests).toHaveLength(1)
      // An export deletes nothing.
      expect(await tablesHolding(email)).toEqual(
        expect.arrayContaining(["intake_contact", "order"])
      )
      expect(out.join("")).not.toContain(email)
      expect(out.join("")).not.toContain(order.token)
      // Another store sees nothing of it.
      expect(
        (
          await api.get(`${PRIVACY}`, {
            ...ok,
            headers: { ...admin.headers, "x-ac-store-id": "sc_other" },
          })
        ).status
      ).toBeGreaterThanOrEqual(400)
    })

    it("erasure request: contact, support text and manual cases erased; order and ledger kept without the address", async () => {
      const { email } = await seedCustomer("erase")
      const before = await ledgerRows()
      expect(before).toHaveLength(2)
      const support = container.resolve<SupportModuleService>(SUPPORT_MODULE)
      const manual = await support.createCase(
        store,
        {
          market: "nl",
          language: "en",
          channel: "email",
          body: `Synthetic manual case from ${email}`,
          sender_email: email,
        },
        { type: "admin", id: "user_e2e" }
      )
      captureLogs()
      let done: any
      try {
        await contact({
          email,
          language: "en",
          message: "Please delete my data (synthetic)",
          topic: "privacy_request",
          privacy_kind: "deletion",
          order_ref: order.ref,
          token: order.token,
        })
        const req = (await aget("?status=verified&kind=deletion")).data
          .requests[0]
        await apost(`/${req.id}/start`)
        done = await apost(`/${req.id}/complete`, {
          resolution: "contact_data_erased",
        })
      } finally {
        stopLogs()
      }
      expect(done.status).toBe(200)
      expect(done.data.request.status).toBe("completed")
      // Nothing personal remains outside the legal tables.
      const holding = (await tablesHolding(email)).filter(
        (t) => !LEGAL_TABLES.has(t)
      )
      expect(holding).toEqual([])
      const [m] = (
        await pg().raw(
          `select "body" from support_message where case_id = ? and direction = 'inbound'`,
          [manual.id]
        )
      ).rows
      expect(m.body).toBe("[redacted]")
      // Legally required rows stay: order, ledger (unchanged, no address).
      const [kept] = await container
        .resolve(Modules.ORDER)
        .listOrders({ id: order.id })
      expect(kept.email).toBe(email)
      expect(await ledgerRows()).toEqual(before)
      expect(JSON.stringify(before)).not.toContain(email)
      // The ledger stays append-only: a delete is refused by the database.
      await expect(
        pg().raw(`delete from financial_entry where order_id = ?`, [order.id])
      ).rejects.toBeTruthy()
      // Logs and the acknowledgement notice never held the address or token.
      expect(out.join("")).not.toContain(email)
      expect(out.join("")).not.toContain(order.token)
      expect(JSON.stringify(testAckOutbox)).not.toContain(order.token)
      // Idempotent: a second erase pass changes nothing.
      const again = await support.eraseRequester(
        store,
        { case_ids: [manual.id], emails: [email] },
        { type: "system", id: "e2e" }
      )
      expect(again.redacted).toBe(0)
    })

    it("address typed into free text (admin-recorded request, manual case) is gone after erasure", async () => {
      const { email } = await seedCustomer("freetext")
      const created = await apost("", {
        kind: "deletion",
        email,
        language: "en",
        details: `Please erase everything for ${email} (synthetic).`,
      })
      expect(created.status).toBe(201)
      const id = created.data.request.id
      await apost(`/${id}/verify`, { order_ref: order.ref, token: order.token })
      await apost(`/${id}/start`)
      const done = await apost(`/${id}/complete`, {
        resolution: "contact_data_erased",
      })
      expect(done.status).toBe(200)
      expect(
        (await tablesHolding(email)).filter((t) => !LEGAL_TABLES.has(t))
      ).toEqual([])
    })

    it("G2: erasure keeps the sent reply text but removes recipient name, e-mail, IBAN and phone", async () => {
      const { email } = await seedCustomer("g2reply")
      const support = container.resolve<SupportModuleService>(SUPPORT_MODULE)
      const manual = await support.createCase(
        store,
        {
          market: "nl",
          language: "en",
          channel: "email",
          body: `Synthetic question from ${email}`,
          sender_email: email,
        },
        { type: "admin", id: "user_e2e" }
      )
      const sentBody = `Dear Ada Synthetic,\nWe sent your parcel to ${email}. Refund goes to NL91ABNA0417164300, call +31 6 12345678 if needed.\nYour order is on its way.`
      await pg().raw(
        `insert into support_message (id, case_id, store_id, direction, body, language, created_by, approved_by, approved_at, created_at, updated_at)
         values (?, ?, ?, 'outbound_approved', ?, 'en', 'user_e2e', 'user_e2e', now(), now(), now())`,
        [`smsg_e2e_${Date.now()}`, manual.id, store, sentBody]
      )
      const created = await apost("", {
        kind: "deletion",
        email,
        language: "en",
        details: "Please erase (synthetic).",
      })
      const id = created.data.request.id
      await apost(`/${id}/verify`, { order_ref: order.ref, token: order.token })
      await apost(`/${id}/start`)
      const done = await apost(`/${id}/complete`, {
        resolution: "contact_data_erased",
      })
      expect(done.status).toBe(200)
      const rows = (
        await pg().raw(
          `select "body", "direction" from support_message where case_id = ? and direction = 'outbound_approved'`,
          [manual.id]
        )
      ).rows
      expect(rows).toHaveLength(1)
      const body: string = rows[0].body
      // Text stays as the record of what was told to the customer.
      expect(body).toContain("We sent your parcel to")
      expect(body).toContain("Your order is on its way.")
      for (const gone of [
        "Ada Synthetic",
        email,
        "NL91ABNA0417164300",
        "12345678",
      ])
        expect(body).not.toContain(gone)
      expect(body).toContain("[name removed]")
      // The whole database holds the address only in the legal order table.
      expect(
        (await tablesHolding(email)).filter((t) => !LEGAL_TABLES.has(t))
      ).toEqual([])
    })

    it("G5: order e-mail is kept inside the 10-year fiscal period and anonymised after it; order and ledger stay", async () => {
      const { email } = await seedCustomer("g5order")
      const before = await ledgerRows()
      const sweep = (now: Date) =>
        runRetention(container, now, { DATA_RETENTION: "on" })
      const emailNow = async () =>
        (await container.resolve(Modules.ORDER).listOrders({ id: order.id }))[0]
          .email
      // Year 2036: cutoff is 1 Jan 2026, the order (Dec 2026) is still inside.
      await sweep(new Date("2036-06-01T00:00:00Z"))
      expect(await emailNow()).toBe(email)
      // Year 2037: cutoff 1 Jan 2027, the order is past the 10-year period.
      const res = await sweep(new Date("2037-01-02T00:00:00Z"))
      expect(res!.order_emails_anonymised).toBeGreaterThan(0)
      expect(await emailNow()).toBe("anonymised@anonymised.invalid")
      const [kept] = await container
        .resolve(Modules.ORDER)
        .listOrders({ id: order.id }, { relations: ["items"] })
      expect(kept.items).toHaveLength(1)
      expect(await ledgerRows()).toEqual(before)
      expect(await tablesHolding(email)).toEqual([])
      // Idempotent: a second sweep anonymises nothing more.
      expect(
        (await sweep(new Date("2037-01-03T00:00:00Z")))!.order_emails_anonymised
      ).toBe(0)
    })

    it("retention job (DATA_RETENTION=on) erases old contacts and text; dry and off delete nothing; ledger and order untouched", async () => {
      const { email } = await seedCustomer("retain")
      const before = await ledgerRows()
      const res = await contact({
        email,
        language: "en",
        message: "Synthetic question for retention",
      })
      expect(res.status).toBeLessThan(300)
      const [c] = (
        await pg().raw(`select case_id from intake_contact where email = ?`, [
          email,
        ])
      ).rows
      await pg().raw(`update support_case set status = 'closed' where id = ?`, [
        c.case_id,
      ])
      const later = new Date(Date.now() + 800 * 86_400_000)
      expect(await runRetention(container, later, {})).toBeNull()
      expect(
        (await runRetention(container, later, { DATA_RETENTION: "dry" }))!
          .contacts_erased
      ).toBeGreaterThan(0)
      expect(await tablesHolding(email)).toEqual(
        expect.arrayContaining(["intake_contact"])
      )
      const on = await runRetention(container, later, { DATA_RETENTION: "on" })
      expect(on!.contacts_erased).toBeGreaterThan(0)
      expect(on!.support_messages_redacted).toBeGreaterThan(0)
      expect(
        (await tablesHolding(email)).filter((t) => !LEGAL_TABLES.has(t))
      ).toEqual([])
      expect(await ledgerRows()).toEqual(before)
      const [kept] = await container
        .resolve(Modules.ORDER)
        .listOrders({ id: order.id })
      expect(kept.email).toBe(email)
    })
  },
})
