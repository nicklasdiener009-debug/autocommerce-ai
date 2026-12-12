import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { generateJwtToken } from "@medusajs/framework/utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { createPaidOrder } from "./helpers/paid-order"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"
import { INVOICING_MODULE } from "../../src/modules/invoicing"
import type InvoicingModuleService from "../../src/modules/invoicing/service"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../src/lib/checkout/constants"
import { ensureCreditNote } from "../../src/lib/invoicing/issue"
import { POST_PURCHASE_MODULE } from "../../src/modules/post-purchase"

/**
 * AG-009-10 VAT invoices over HTTP: issue on first use for a paid order,
 * PDF download for the customer (order token) and for admins (store scope),
 * credit note after a refund, concurrency of the number sequence. Synthetic data.
 */

applyTestEnv()
process.env.LEGAL_SELLER_NAME = "Example Handel B.V."
process.env.LEGAL_SELLER_STREET = "Teststraat 1"
process.env.LEGAL_SELLER_POSTAL_CODE = "1011 AA"
process.env.LEGAL_SELLER_CITY = "Amsterdam"
process.env.LEGAL_SELLER_COUNTRY = "NL"
process.env.LEGAL_SELLER_VAT_ID = "NL000000000B01"
jest.setTimeout(240 * 1000)

const NOT_FOUND = { code: "not_found", message: "Order not found" }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let storeA = ""
    let storeB = ""
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const tokenHeader = (token: string) => ({
      ...ok,
      headers: { "x-ac-order-token": token },
    })
    const svc = () => container.resolve<InvoicingModuleService>(INVOICING_MODULE)
    const pg = () => container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

    /** A paid order with 21 % VAT inside its price (tax-inclusive) and a shipping method. */
    async function paidOrder(channel: string) {
      const base = await createPaidOrder(container, channel, {
        asStripeCheckout: true,
        capture: 121,
      })
      const orders = container.resolve(Modules.ORDER) as any
      await orders.createOrderLineItemTaxLines?.(base.order_id, [])
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: channel })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: base.order_id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await container
        .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
        .issueAccess(cart.id)
      return { ...base, ref: access.order_ref, token: access.access_token }
    }

    beforeAll(async () => {
      container = getContainer()
      const channels = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Invoice A" }, { name: "Invoice B" }])
      storeA = channels[0].id
      storeB = channels[1].id
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "invoices@example.test" })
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
        title: "invoices test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    describe("customer routes (order token)", () => {
      it("lists nothing without a valid token, same 404 as the status route", async () => {
        const o = await paidOrder(storeA)
        const base = `/store/ac/orders/${o.ref}/invoices`
        const none = await api.get(base, ok)
        const wrong = await api.get(base, tokenHeader("x".repeat(43)))
        const unknown = await api.get(
          `/store/ac/orders/${"A".repeat(22)}/invoices`,
          tokenHeader(o.token)
        )
        for (const r of [none, wrong, unknown]) {
          expect(r.status).toBe(404)
          expect(r.data).toEqual(NOT_FOUND)
        }
      })

      it("issues the invoice on first use and downloads it as a PDF", async () => {
        const o = await paidOrder(storeA)
        const list = await api.get(
          `/store/ac/orders/${o.ref}/invoices`,
          tokenHeader(o.token)
        )
        expect(list.status).toBe(200)
        expect(list.data.draft).toBe(true)
        expect(list.data.invoices).toHaveLength(1)
        const inv = list.data.invoices[0]
        expect(inv).toMatchObject({ kind: "invoice", currency: "EUR" })
        expect(inv.number).toMatch(/^INV-\d{6}$/)
        expect(inv.gross_minor).toBe(12_100)

        const pdf = await api.get(
          `/store/ac/orders/${o.ref}/invoices/${inv.id}/pdf`,
          { ...tokenHeader(o.token), responseType: "arraybuffer" }
        )
        expect(pdf.status).toBe(200)
        expect(pdf.headers["content-type"]).toBe("application/pdf")
        expect(pdf.headers["content-disposition"]).toContain(`${inv.number}.pdf`)
        expect(pdf.headers["cache-control"]).toMatch(/no-store/)
        expect(Buffer.from(pdf.data).subarray(0, 5).toString()).toBe("%PDF-")

        // A second call issues nothing new.
        const again = await api.get(
          `/store/ac/orders/${o.ref}/invoices`,
          tokenHeader(o.token)
        )
        expect(again.data.invoices).toHaveLength(1)
        expect(again.data.invoices[0].id).toBe(inv.id)
      })

      it("another order's token cannot fetch this invoice", async () => {
        const a = await paidOrder(storeA)
        const b = await paidOrder(storeA)
        const la = await api.get(`/store/ac/orders/${a.ref}/invoices`, tokenHeader(a.token))
        const id = la.data.invoices[0].id
        const stolen = await api.get(`/store/ac/orders/${b.ref}/invoices/${id}/pdf`, tokenHeader(b.token))
        expect(stolen.status).toBe(404)
        expect(
          (await api.get(`/store/ac/orders/${a.ref}/invoices/bad%20id/pdf`, tokenHeader(a.token))).status
        ).toBe(404)
      })

      it("an unpaid order has no invoice", async () => {
        const o = await paidOrder(storeA)
        await pg().raw(
          `update payment set provider_id = 'pp_system_default' where provider_id = ? and id in (select payment_id from order_payment_collection opc join payment_collection pc on pc.id = opc.payment_collection_id join payment p on p.payment_collection_id = pc.id where opc.order_id = ?)`,
          [STRIPE_CHECKOUT_PROVIDER_ID, o.order_id]
        )
        const r = await api.get(`/store/ac/orders/${o.ref}/invoices`, tokenHeader(o.token))
        expect(r.status).toBe(200)
        expect(r.data.invoices).toEqual([])
      })
    })

    describe("admin routes (store scope, signed-in user)", () => {
      it("lists and downloads in its own store, 404 in another, 401 without auth", async () => {
        const o = await paidOrder(storeA)
        await api.get(`/store/ac/orders/${o.ref}/invoices`, tokenHeader(o.token))
        const list = await api.get(
          `/admin/ac/invoices?store_id=${storeA}&order_id=${o.order_id}`,
          { ...ok, ...admin }
        )
        expect(list.status).toBe(200)
        expect(list.data.invoices).toHaveLength(1)
        const id = list.data.invoices[0].id
        const pdf = await api.get(`/admin/ac/invoices/${id}/pdf?store_id=${storeA}`, {
          ...ok,
          ...admin,
          responseType: "arraybuffer",
        })
        expect(pdf.status).toBe(200)
        expect(Buffer.from(pdf.data).subarray(0, 5).toString()).toBe("%PDF-")
        const other = await api.get(`/admin/ac/invoices/${id}/pdf?store_id=${storeB}`, { ...ok, ...admin })
        expect(other.status).toBe(404)
        const otherList = await api.get(
          `/admin/ac/invoices?store_id=${storeB}&order_id=${o.order_id}`,
          { ...ok, ...admin }
        )
        expect(otherList.data.invoices).toEqual([])
        expect(
          (await api.get(`/admin/ac/invoices?store_id=${storeA}&order_id=${o.order_id}`, ok)).status
        ).toBe(401)
        // A secret API key is not a person: 403.
        expect(
          (await api.get(`/admin/ac/invoices?store_id=${storeA}&order_id=${o.order_id}`, { ...ok, ...apiKey })).status
        ).toBe(403)
        expect(
          (await api.get(`/admin/ac/invoices?store_id=nope&order_id=${o.order_id}`, { ...ok, ...admin })).status
        ).toBe(404)
        expect(
          (await api.get(`/admin/ac/invoices?store_id=${storeA}`, { ...ok, ...admin })).status
        ).toBe(400)
      })
    })

    describe("numbering and credit notes", () => {
      it("many orders opened at once get distinct consecutive numbers", async () => {
        const orders = await Promise.all(Array.from({ length: 8 }, () => paidOrder(storeA)))
        const before = Number(
          (await pg().raw(`select count(*)::int as n from ac_invoice where series = 'invoice'`)).rows[0].n
        )
        const res = await Promise.all(
          orders.map((o) => api.get(`/store/ac/orders/${o.ref}/invoices`, tokenHeader(o.token)))
        )
        expect(res.every((r) => r.status === 200)).toBe(true)
        const rows = (
          await pg().raw(`select number from ac_invoice where series = 'invoice' order by number`)
        ).rows.map((r: any) => Number(r.number))
        expect(rows).toEqual(Array.from({ length: before + 8 }, (_, i) => i + 1))
      })

      it("a succeeded refund gets a credit note that references the invoice", async () => {
        const o = await paidOrder(storeA)
        await api.get(`/store/ac/orders/${o.ref}/invoices`, tokenHeader(o.token))
        const post = container.resolve<any>(POST_PURCHASE_MODULE)
        const original = post.getRefund
        post.getRefund = async () => ({
          id: "pprfd_http1",
          store_id: storeA,
          order_id: o.order_id,
          status: "succeeded",
          amount_minor: 4_000,
          reason_code: "damaged",
        })
        try {
          const first = await ensureCreditNote(container, storeA, "pprfd_http1")
          const second = await ensureCreditNote(container, storeA, "pprfd_http1")
          expect(first.created).toBe(true)
          expect(second.created).toBe(false)
          expect(first.invoice.gross_minor).toBe(-4_000)
        } finally {
          post.getRefund = original
        }
        const list = await api.get(`/store/ac/orders/${o.ref}/invoices`, tokenHeader(o.token))
        const kinds = list.data.invoices.map((i: any) => i.kind)
        expect(kinds).toEqual(["credit_note", "invoice"].sort())
        const cn = list.data.invoices.find((i: any) => i.kind === "credit_note")
        expect(cn.number).toMatch(/^CN-\d{6}$/)
        expect(cn.original_invoice_id).toBe(list.data.invoices.find((i: any) => i.kind === "invoice").id)
      })
    })
  },
})
