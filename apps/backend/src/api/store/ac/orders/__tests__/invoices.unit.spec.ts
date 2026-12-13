import { GET as list } from "../[order_ref]/invoices/route"
import { GET as pdf } from "../[order_ref]/invoices/[invoice_id]/pdf/route"
import { orderIdForRequest } from "../[order_ref]/invoices/shared"
import { statusFailIpLimiter, statusFailRefLimiter } from "../../rate-limits"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { INVOICING_MODULE } from "../../../../../modules/invoicing"
import { InvoiceError } from "../../../../../lib/invoicing/document"

/** Store invoice routes with services replaced by fakes (synthetic data). */
const mocks = {
  ensureInvoice: jest.fn(),
  ensureCreditNotes: jest.fn(),
  checkLimit: jest.fn(),
  renderPdf: jest.fn(),
}
jest.mock("../../../../../lib/invoicing/issue", () => ({
  ensureInvoice: (...a: unknown[]) => mocks.ensureInvoice(...a),
  ensureCreditNotesForOrder: (...a: unknown[]) => mocks.ensureCreditNotes(...a),
}))
jest.mock("../../../../../lib/rate-limit", () => ({
  ...jest.requireActual("../../../../../lib/rate-limit"),
  checkLimit: (...a: unknown[]) => mocks.checkLimit(...a),
  clientIpKey: () => "ip",
}))
jest.mock("../../../../../lib/invoicing/pdf", () => ({
  renderPdf: (...a: unknown[]) => mocks.renderPdf(...a),
}))

const resolveAccess = jest.fn()
const graph = jest.fn()
const invoicing = {
  listForOrder: jest.fn(),
  getDocument: jest.fn(),
}
const scope = {
  resolve: (k: string) => {
    if (k === ORDER_ACCESS_MODULE) return { resolveAccess }
    if (k === INVOICING_MODULE) return invoicing
    if (k === "query") return { graph }
    return { error: jest.fn() }
  },
}
const res = () => {
  const r: any = { statusCode: 0, body: undefined }
  r.setHeader = jest.fn()
  r.end = jest.fn()
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (params: Record<string, string> = { order_ref: "ref" }) =>
  ({ scope, params, get: jest.fn().mockReturnValue("tok") }) as any

beforeEach(() => {
  jest.resetAllMocks()
  resolveAccess.mockResolvedValue("cart_1")
  graph.mockResolvedValue({ data: [{ order_id: "order_1" }] })
  mocks.checkLimit.mockResolvedValue({ allowed: true })
})

describe("orderIdForRequest", () => {
  it("answers the same 404 for no access and for a cart without an order", async () => {
    resolveAccess.mockResolvedValue(null)
    const a = res()
    expect(await orderIdForRequest(req(), a)).toBeUndefined()
    expect(a.statusCode).toBe(404)
    expect(mocks.checkLimit).toHaveBeenCalledWith(
      statusFailRefLimiter,
      "ref",
      expect.anything()
    )
    expect(graph).not.toHaveBeenCalled()
    resolveAccess.mockResolvedValue("cart_1")
    graph.mockResolvedValue({ data: [] })
    const b = res()
    expect(await orderIdForRequest(req(), b)).toBeUndefined()
    expect(b.statusCode).toBe(404)
    expect(b.body).toEqual(a.body)
  })
  it.each([
    [7, 0, "7"],
    [0, 9, "9"],
    [15, 7, "15"],
    [5, 17, "17"],
  ] as const)(
    "uses the longest denied wait for IP %i and reference %i",
    async (ipWait, refWait, retryAfter) => {
      resolveAccess.mockResolvedValue(null)
      for (const wait of [ipWait, refWait]) {
        mocks.checkLimit.mockResolvedValueOnce(
          wait ? { allowed: false, retryAfterSeconds: wait } : { allowed: true }
        )
      }
      const r = res()
      await orderIdForRequest(req({}), r)
      expect(mocks.checkLimit).toHaveBeenCalledTimes(2)
      expect(mocks.checkLimit).toHaveBeenCalledWith(
        statusFailIpLimiter,
        "ip",
        expect.anything()
      )
      expect(mocks.checkLimit).toHaveBeenCalledWith(
        statusFailRefLimiter,
        "",
        expect.anything()
      )
      expect(r.statusCode).toBe(429)
      expect(r.setHeader).toHaveBeenCalledWith("Retry-After", retryAfter)
      expect(r.body).toEqual({
        code: "rate_limited",
        message: "Too many requests",
      })
      expect(graph).not.toHaveBeenCalled()
    }
  )
  it("uses the supplied order token and only follows the authorized cart", async () => {
    const request = req()
    expect(await orderIdForRequest(request, res())).toBe("order_1")
    expect(request.get).toHaveBeenCalledWith("x-ac-order-token")
    expect(resolveAccess).toHaveBeenCalledWith("ref", "tok")
    expect(graph).toHaveBeenCalledWith({
      entity: "order_cart",
      fields: ["order_id"],
      filters: { cart_id: "cart_1" },
    })
    expect(mocks.checkLimit).not.toHaveBeenCalled()
  })
})

describe("GET invoices", () => {
  it("stops when access is refused", async () => {
    resolveAccess.mockResolvedValue(null)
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
        order_id: "order_1",
        store_id: "s1",
        document: { private: true },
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
    expect(invoicing.listForOrder).toHaveBeenCalledWith("s1", "order_1")
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({
      draft: true,
      invoices: [
        {
          id: "inv_1",
          kind: "invoice",
          number: "N-1",
          issued_on: "2026-12-12",
          currency: "eur",
          gross_minor: 100,
          original_invoice_id: null,
        },
      ],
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
    resolveAccess.mockResolvedValue(null)
    const r = res()
    await pdf(pr("inv_1"), r)
    expect(r.statusCode).toBe(404)
    expect(invoicing.getDocument).not.toHaveBeenCalled()
    expect(mocks.renderPdf).not.toHaveBeenCalled()
  })
  const notFound = { code: "not_found", message: "not found" }
  it.each([undefined, "", "bad id!", "a".repeat(129)])(
    "rejects missing or invalid IDs before lookup (%#)",
    async (id) => {
      const r = res()
      await pdf(id === undefined ? req() : pr(id), r)
      expect(invoicing.getDocument).not.toHaveBeenCalled()
      expect([r.statusCode, r.body]).toEqual([404, notFound])
      expect(mocks.renderPdf).not.toHaveBeenCalled()
    }
  )
  it.each([null, { order_id: "order_2" }])(
    "gives identical 404s for unknown and foreign documents (%#)",
    async (row) => {
      invoicing.getDocument.mockResolvedValue(row)
      const r = res()
      await pdf(pr("inv_other"), r)
      expect(invoicing.getDocument).toHaveBeenCalledWith("inv_other", null)
      expect([r.statusCode, r.body]).toEqual([404, notFound])
      expect(mocks.renderPdf).not.toHaveBeenCalled()
      expect(r.end).not.toHaveBeenCalled()
    }
  )
  const row = {
    order_id: "order_1",
    number_text: "N-1",
    issued_at: "2026-12-12T10:00:00Z",
    document: { currency: "eur" },
  }
  it.each(["inv_1", "A".repeat(128)])(
    "returns a private download for this order (%#)",
    async (id) => {
      invoicing.getDocument.mockResolvedValue(row)
      const bytes = Buffer.from("%PDF-test")
      mocks.renderPdf.mockResolvedValue(bytes)
      const r = res()
      await pdf(pr(id), r)
      expect(invoicing.getDocument).toHaveBeenCalledWith(id, null)
      expect(mocks.renderPdf).toHaveBeenCalledWith(row.document, {
        number_text: row.number_text,
        issued_at: row.issued_at,
      })
      expect(r.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/pdf"
      )
      expect(r.setHeader).toHaveBeenCalledWith(
        "Content-Disposition",
        'attachment; filename="N-1.pdf"'
      )
      expect(r.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "private, no-store"
      )
      expect(r.setHeader).toHaveBeenCalledWith(
        "X-Content-Type-Options",
        "nosniff"
      )
      expect(r.statusCode).toBe(200)
      expect(r.end).toHaveBeenCalledWith(bytes)
    }
  )
  it.each(["access", "lookup", "render"])(
    "propagates %s failures before starting a download",
    async (stage) => {
      const error = new Error(stage)
      invoicing.getDocument.mockResolvedValue(row)
      if (stage === "access") resolveAccess.mockRejectedValue(error)
      if (stage === "lookup") invoicing.getDocument.mockRejectedValue(error)
      if (stage === "render") mocks.renderPdf.mockRejectedValue(error)
      const r = res()
      await expect(pdf(pr("inv_1"), r)).rejects.toBe(error)
      expect(r.setHeader).not.toHaveBeenCalled()
      expect(r.statusCode).toBe(0)
      expect(r.end).not.toHaveBeenCalled()
    }
  )
})
