import { GET as list } from "../[order_ref]/invoices/route"
import { GET as pdf } from "../[order_ref]/invoices/[invoice_id]/pdf/route"
import { orderIdForRequest } from "../[order_ref]/invoices/shared"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { INVOICING_MODULE } from "../../../../../modules/invoicing"
import { InvoiceError } from "../../../../../lib/invoicing/document"

/** Store invoice routes with services replaced by fakes (synthetic data). */
const mocks = {
  ensureInvoice: jest.fn(),
  ensureCreditNotes: jest.fn(),
  checkLimit: jest.fn(),
  sendRateLimited: jest.fn(),
  sendPdf: jest.fn(),
}
jest.mock("../../../../../lib/invoicing/issue", () => ({
  ensureInvoice: (...a: unknown[]) => mocks.ensureInvoice(...a),
  ensureCreditNotesForOrder: (...a: unknown[]) => mocks.ensureCreditNotes(...a),
}))
jest.mock("../../../../../lib/rate-limit", () => ({
  ...jest.requireActual("../../../../../lib/rate-limit"),
  checkLimit: (...a: unknown[]) => mocks.checkLimit(...a),
  clientIpKey: () => "ip",
  sendRateLimited: (...a: unknown[]) => mocks.sendRateLimited(...a),
}))
jest.mock("../../../../../lib/invoicing/http", () => {
  const actual = jest.requireActual("../../../../../lib/invoicing/http")
  return { ...actual, sendPdf: (...a: unknown[]) => mocks.sendPdf(...a) }
})

let cartId: string | null
let links: { order_id?: string }[]
const invoicing = {
  listForOrder: jest.fn(),
  getDocument: jest.fn(),
}
const scope = {
  resolve: (k: string) => {
    if (k === ORDER_ACCESS_MODULE) return { resolveAccess: async () => cartId }
    if (k === INVOICING_MODULE) return invoicing
    if (k === "query")
      return {
        graph: async (q: { entity: string }) => ({
          data:
            q.entity === "cart"
              ? [{ id: cartId, sales_channel_id: "sc_a" }]
              : links,
        }),
      }
    return { error: jest.fn() }
  },
}
const res = () => {
  const r: any = { statusCode: 0, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (
  params: Record<string, string> = { order_ref: "ref" },
  channels = ["sc_a"]
) =>
  ({
    scope,
    params,
    get: () => "tok",
    publishable_key_context: { sales_channel_ids: channels },
  }) as any

beforeEach(() => {
  jest.clearAllMocks()
  cartId = "cart_1"
  links = [{ order_id: "order_1" }]
  mocks.checkLimit.mockResolvedValue({ allowed: true })
})

describe("orderIdForRequest", () => {
  it("answers the same 404 for no access and for a cart without an order", async () => {
    cartId = null
    const a = res()
    expect(await orderIdForRequest(req(), a)).toBeUndefined()
    expect(a.statusCode).toBe(404)
    cartId = "cart_1"
    links = []
    const b = res()
    expect(await orderIdForRequest(req(), b)).toBeUndefined()
    expect(b.statusCode).toBe(404)
    expect(b.body).toEqual(a.body)
  })
  it("answers the same 404 for a valid token under another store's key (B184-01)", async () => {
    cartId = null
    const a = res()
    await orderIdForRequest(req(), a)
    cartId = "cart_1"
    for (const channels of [["sc_b"], [], null as any]) {
      const b = res()
      expect(
        await orderIdForRequest(req(undefined, channels), b)
      ).toBeUndefined()
      expect([b.statusCode, b.body]).toEqual([404, a.body])
    }
    const own = res()
    expect(await orderIdForRequest(req(), own)).toBe("order_1")
  })
  it("rate limits repeated failures", async () => {
    cartId = null
    mocks.checkLimit
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 7 })
      .mockResolvedValueOnce({ allowed: true })
    const r = res()
    await orderIdForRequest(req({}), r)
    expect(mocks.sendRateLimited).toHaveBeenCalledWith(r, 7)
    expect(r.statusCode).toBe(0)
  })
  it("uses the largest Retry-After and tolerates a decision that reads as allowed", async () => {
    cartId = null
    let reads = 0
    mocks.checkLimit
      .mockResolvedValueOnce({
        get allowed() {
          return reads++ === 0 ? false : true
        },
        retryAfterSeconds: 4,
      })
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 11 })
    const r = res()
    await orderIdForRequest(req({}), r)
    expect(mocks.sendRateLimited).toHaveBeenCalledWith(r, 11)
  })
  it("returns the order id", async () => {
    expect(await orderIdForRequest(req(), res())).toBe("order_1")
  })
})

describe("GET invoices", () => {
  it("stops when access is refused", async () => {
    cartId = null
    const r = res()
    await list(req(), r)
    expect(r.statusCode).toBe(404)
    expect(mocks.ensureInvoice).not.toHaveBeenCalled()
  })
  it.each(["not_paid", "seller_not_configured"])(
    "answers an empty list for %s",
    async (code) => {
      mocks.ensureInvoice.mockRejectedValue({ code })
      const r = res()
      await list(req(), r)
      expect(r.statusCode).toBe(200)
      expect(r.body).toEqual({ invoices: [] })
    }
  )
  it("answers an empty list when no invoice exists", async () => {
    mocks.ensureInvoice.mockResolvedValue({ invoice: null })
    const r = res()
    await list(req(), r)
    expect(r.body).toEqual({ invoices: [] })
  })
  it("lists the documents as a draft", async () => {
    mocks.ensureInvoice.mockResolvedValue({ invoice: { store_id: "s1" } })
    invoicing.listForOrder.mockResolvedValue([
      {
        id: "inv_1",
        series: "invoice",
        number_text: "N-1",
        issued_at: "2026-12-12T10:00:00Z",
        currency: "eur",
        gross_minor: 100,
        original_invoice_id: null,
      },
    ])
    const r = res()
    await list(req(), r)
    expect(mocks.ensureCreditNotes).toHaveBeenCalledWith(scope, "s1", "order_1")
    expect(r.body).toMatchObject({ draft: true })
    expect(r.body.invoices[0]).toMatchObject({
      id: "inv_1",
      issued_on: "2026-12-12",
    })
  })
  it("maps a coded failure and rethrows others", async () => {
    mocks.ensureInvoice.mockRejectedValueOnce(
      new InvoiceError("conflict", 409, "x")
    )
    const r = res()
    await list(req(), r)
    expect(r.statusCode).toBe(409)
    mocks.ensureInvoice.mockRejectedValueOnce(new Error("boom"))
    await expect(list(req(), res())).rejects.toThrow("boom")
  })
})

describe("GET invoice pdf", () => {
  const pr = (id: string) => req({ order_ref: "ref", invoice_id: id })
  it("stops when access is refused", async () => {
    cartId = null
    const r = res()
    await pdf(pr("inv_1"), r)
    expect(r.statusCode).toBe(404)
  })
  it("404s a malformed id, an unknown id and another order's document", async () => {
    for (const id of ["bad id!", "inv_x", "inv_other"]) {
      invoicing.getDocument.mockResolvedValue(
        id === "inv_other" ? { order_id: "order_2" } : null
      )
      const r = res()
      await pdf(pr(id), r)
      expect(r.statusCode).toBe(404)
    }
    expect(mocks.sendPdf).not.toHaveBeenCalled()
  })
  it("404s a request without an invoice id", async () => {
    const r = res()
    await pdf(req({ order_ref: "ref" }), r)
    expect(r.statusCode).toBe(404)
    expect(invoicing.getDocument).not.toHaveBeenCalled()
  })
  it("sends this order's document", async () => {
    const row = { order_id: "order_1" }
    invoicing.getDocument.mockResolvedValue(row)
    const r = res()
    await pdf(pr("inv_1"), r)
    expect(mocks.sendPdf).toHaveBeenCalledWith(r, row)
  })
})
