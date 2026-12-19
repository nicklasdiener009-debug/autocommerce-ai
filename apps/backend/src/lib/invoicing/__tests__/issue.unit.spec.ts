import {
  ensureCreditNote,
  ensureCreditNotesForOrder,
  ensureInvoice,
  orderFactsOf,
} from "../issue"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../checkout/constants"
import { INVOICING_MODULE } from "../../../modules/invoicing"
import { POST_PURCHASE_MODULE } from "../../../modules/post-purchase"

const SELLER_ENV = {
  LEGAL_SELLER_NAME: "Example Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
}
const SELLER_KEYS = [...Object.keys(SELLER_ENV), "LEGAL_SELLER_KEY"]
const saved: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const k of SELLER_KEYS) saved[k] = process.env[k]
})
afterEach(() => {
  for (const k of SELLER_KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})
const setSeller = () => Object.assign(process.env, SELLER_ENV)
const clearSeller = () => SELLER_KEYS.forEach((k) => delete process.env[k])

const paidOrder = (over: Record<string, unknown> = {}) => ({
  id: "order_1",
  display_id: 7,
  created_at: "2026-12-10T10:00:00.000Z",
  email: "a@example.com",
  locale: "nl-NL",
  currency_code: "eur",
  total: 25.95,
  sales_channel_id: "sc_1",
  items: [
    {
      id: "li_1",
      title: "Mok",
      variant_title: "Wit",
      quantity: 2,
      total: 21,
      tax_lines: [{ rate: 21 }],
    },
  ],
  shipping_methods: [
    { name: "Standard", total: 4.95, tax_lines: [{ rate: 21 }] },
  ],
  shipping_address: { first_name: "A", last_name: "B", country_code: "nl" },
  billing_address: {
    first_name: "A",
    last_name: "B",
    address_1: "Straat 1",
    postal_code: "1011 AA",
    city: "Amsterdam",
    country_code: "nl",
  },
  payment_collections: [
    {
      status: "completed",
      payments: [
        { provider_id: STRIPE_CHECKOUT_PROVIDER_ID, captured_at: "2026-12-10" },
      ],
    },
  ],
  ...over,
})

function container(opts: {
  order?: any
  existing?: any[]
  refund?: any
  ret?: any
  refunds?: any[]
  issueInvoice?: jest.Mock
  issueCreditNote?: jest.Mock
}) {
  const svc: any = {
    listForOrder: jest.fn(async () => opts.existing ?? []),
    issueInvoice:
      opts.issueInvoice ??
      jest.fn(async (a: any) => ({
        invoice: { id: "inv_new", ...a },
        created: true,
      })),
    issueCreditNote:
      opts.issueCreditNote ??
      jest.fn(async () => ({ invoice: { id: "cn_1" }, created: true })),
  }
  const post: any = {
    getRefund: jest.fn(async () => opts.refund),
    getReturn: jest.fn(async () => {
      if (opts.ret === "throw") throw new Error("gone")
      return opts.ret
    }),
    listRefunds: jest.fn(async () => opts.refunds ?? []),
  }
  const logger = { error: jest.fn() }
  const c: any = {
    resolve: (key: unknown) => {
      if (key === INVOICING_MODULE) return svc
      if (key === POST_PURCHASE_MODULE) return post
      if (key === "logger") return logger
      return { graph: async () => ({ data: opts.order ? [opts.order] : [] }) }
    },
  }
  return { c, svc, post, logger }
}

describe("orderFactsOf", () => {
  it("builds minor-unit facts with the rate of every line", () => {
    const f = orderFactsOf(paidOrder())
    expect(f.total_minor).toBe(2595)
    expect(f.items[0]).toMatchObject({
      quantity: 2,
      gross_minor: 2100,
      unit_gross_minor: 1050,
      rate_bp: 2100,
    })
    expect(f.shipping[0]).toMatchObject({ gross_minor: 495, rate_bp: 2100 })
    expect(f.buyer.name).toContain("A B")
  })
  it("refuses a non-EUR order", () => {
    expect(() => orderFactsOf(paidOrder({ currency_code: "usd" }))).toThrow(
      expect.objectContaining({ code: "currency_unsupported" })
    )
  })
  it("fails loudly for a line without a tax line, never a silent 0 %", () => {
    const o = paidOrder()
    o.items[0].tax_lines = []
    expect(() => orderFactsOf(o)).toThrow(
      expect.objectContaining({ code: "missing_tax_line" })
    )
  })
  it("free shipping needs no tax line and is 0 bp", () => {
    const o = paidOrder({
      shipping_methods: [{ name: "Free", total: 0, tax_lines: [] }],
    })
    expect(orderFactsOf(o).shipping[0]).toMatchObject({
      gross_minor: 0,
      rate_bp: 0,
    })
  })
  it("falls back to the shipping address as buyer and clamps quantity to 1", () => {
    const o = paidOrder({ billing_address: null })
    o.items[0].quantity = 0
    const f = orderFactsOf(o)
    expect(f.buyer.country_code).toBe("nl")
    expect(f.items[0].quantity).toBe(1)
  })
})

describe("ensureInvoice", () => {
  it("404 for an unknown order", async () => {
    const { c } = container({})
    await expect(ensureInvoice(c, "x")).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    })
  })
  it("refuses an unpaid order and an order paid outside the Stripe path", async () => {
    const unpaid = paidOrder({
      payment_collections: [{ status: "not_paid", payments: [] }],
    })
    await expect(
      ensureInvoice(container({ order: unpaid }).c, "o")
    ).rejects.toMatchObject({ code: "not_paid" })
    const other = paidOrder()
    other.payment_collections[0].payments[0].provider_id = "pp_system_default"
    await expect(
      ensureInvoice(container({ order: other }).c, "o")
    ).rejects.toMatchObject({ code: "not_paid" })
  })
  it("refuses an order without a store", async () => {
    const o = paidOrder({ sales_channel_id: null })
    await expect(
      ensureInvoice(container({ order: o }).c, "o")
    ).rejects.toMatchObject({ code: "no_store" })
  })
  it("returns the existing invoice without issuing", async () => {
    const { c, svc } = container({
      order: paidOrder(),
      existing: [{ id: "inv_old", series: "invoice" }],
    })
    const r = await ensureInvoice(c, "order_1")
    expect(r).toEqual({
      invoice: { id: "inv_old", series: "invoice" },
      created: false,
    })
    expect(svc.issueInvoice).not.toHaveBeenCalled()
  })
  it("never burns a number while the seller is incomplete", async () => {
    clearSeller()
    const { c, svc } = container({ order: paidOrder() })
    await expect(ensureInvoice(c, "order_1")).rejects.toMatchObject({
      code: "seller_not_configured",
    })
    expect(svc.issueInvoice).not.toHaveBeenCalled()
  })
  it("issues once with store, order and seller key", async () => {
    setSeller()
    const { c, svc } = container({ order: paidOrder() })
    const r = await ensureInvoice(c, "order_1")
    expect(r.created).toBe(true)
    expect(svc.issueInvoice).toHaveBeenCalledTimes(1)
    expect(svc.issueInvoice.mock.calls[0][0]).toMatchObject({
      store_id: "sc_1",
      order_id: "order_1",
      seller_key: "default",
    })
  })
})

describe("ensureCreditNote", () => {
  const refund = (over: Record<string, unknown> = {}) => ({
    id: "rr_1",
    order_id: "order_1",
    status: "succeeded",
    currency: "EUR",
    amount_minor: 500,
    return_request_id: null,
    ...over,
  })
  const original = {
    id: "inv_old",
    series: "invoice",
    currency: "EUR",
    seller_key: "default",
  }
  it("refuses a refund that has not succeeded", async () => {
    const { c, svc } = container({ refund: refund({ status: "pending" }) })
    await expect(ensureCreditNote(c, "sc_1", "rr_1")).rejects.toMatchObject({
      code: "refund_not_succeeded",
    })
    expect(svc.issueCreditNote).not.toHaveBeenCalled()
  })
  it("refuses a currency mismatch with the invoice", async () => {
    const { c, svc } = container({
      order: paidOrder(),
      existing: [original],
      refund: refund({ currency: "USD" }),
    })
    await expect(ensureCreditNote(c, "sc_1", "rr_1")).rejects.toMatchObject({
      code: "currency_mismatch",
    })
    expect(svc.issueCreditNote).not.toHaveBeenCalled()
  })
  it("issues against the original invoice (a missing return is not fatal)", async () => {
    const { c, svc } = container({
      order: paidOrder(),
      existing: [original],
      refund: refund({ return_request_id: "ret_1" }),
      ret: "throw",
    })
    const r = await ensureCreditNote(c, "sc_1", "rr_1")
    expect(r.created).toBe(true)
    expect(svc.issueCreditNote.mock.calls[0][0]).toMatchObject({
      store_id: "sc_1",
      order_id: "order_1",
      original_invoice_id: "inv_old",
      refund_request_id: "rr_1",
      seller_key: "default",
    })
  })
})

describe("ensureCreditNotesForOrder", () => {
  it("issues oldest first, logs and reports a failure, never throws", async () => {
    const order: string[] = []
    const issueCreditNote = jest.fn()
    const { c, post, logger } = container({
      order: paidOrder(),
      existing: [
        {
          id: "inv_old",
          series: "invoice",
          currency: "EUR",
          seller_key: "default",
        },
      ],
      refunds: [{ id: "rr_new" }, { id: "rr_bad" }, { id: "rr_old" }],
      issueCreditNote,
    })
    post.getRefund.mockImplementation(async (id: string) => {
      order.push(id)
      if (id === "rr_bad") return { id, status: "pending", order_id: "order_1" }
      return {
        id,
        status: "succeeded",
        order_id: "order_1",
        currency: "EUR",
        amount_minor: 100,
        return_request_id: null,
      }
    })
    issueCreditNote.mockResolvedValue({ invoice: { id: "cn" }, created: true })
    const r = await ensureCreditNotesForOrder(c, "sc_1", "order_1")
    expect(order).toEqual(["rr_old", "rr_bad", "rr_new"])
    expect(r.issued).toHaveLength(2)
    expect(r.failed).toEqual([
      { refund_request_id: "rr_bad", code: "refund_not_succeeded" },
    ])
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})
