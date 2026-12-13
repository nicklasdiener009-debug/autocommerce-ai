import invoiceOrderPlaced, {
  config as placedConfig,
} from "../invoice-order-placed"
import invoiceRefundSucceeded, {
  config as refundConfig,
} from "../invoice-refund-succeeded"
import { InvoiceError } from "../../lib/invoicing/document"

/** Invoice subscribers with the issuing functions replaced (synthetic ids). */
const mocks = { ensureInvoice: jest.fn(), ensureCreditNote: jest.fn() }
jest.mock("../../lib/invoicing/issue", () => ({
  ensureInvoice: (...a: unknown[]) => mocks.ensureInvoice(...a),
  ensureCreditNote: (...a: unknown[]) => mocks.ensureCreditNote(...a),
}))

const error = jest.fn()
const container = { resolve: () => ({ error }) } as any

beforeEach(() => {
  jest.resetAllMocks()
})

describe("invoice-order-placed", () => {
  it("ignores a missing or foreign id", async () => {
    await invoiceOrderPlaced({ event: { data: {} }, container } as any)
    await invoiceOrderPlaced({ event: {}, container } as any)
    await invoiceOrderPlaced({
      event: { data: { id: "cart_1" } },
      container,
    } as any)
    expect(mocks.ensureInvoice).not.toHaveBeenCalled()
  })
  it("issues for an order", async () => {
    mocks.ensureInvoice.mockResolvedValue({})
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    expect(mocks.ensureInvoice).toHaveBeenCalledTimes(1)
    expect(mocks.ensureInvoice).toHaveBeenCalledWith(container, "order_1")
    expect(error).not.toHaveBeenCalled()
  })
  it("skips an unpaid order silently, logs any other failure", async () => {
    mocks.ensureInvoice.mockRejectedValueOnce({ code: "not_paid" })
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    expect(error).not.toHaveBeenCalled()
    mocks.ensureInvoice.mockRejectedValueOnce(
      new InvoiceError("seller_not_configured", 409, "private seller detail")
    )
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    mocks.ensureInvoice.mockRejectedValueOnce(new Error("private order detail"))
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    expect(error.mock.calls).toEqual([
      [
        "[invoicing] invoice.failed order_id=order_1 code=seller_not_configured",
      ],
      ["[invoicing] invoice.failed order_id=order_1 code=error"],
    ])
  })
  it("subscribes to order.placed", () => {
    expect(placedConfig).toEqual({
      event: "order.placed",
      context: { subscriberId: "ac-invoice-order-placed" },
    })
  })
})

describe("invoice-refund-succeeded", () => {
  const ev = (data: unknown) => ({ event: { data }, container }) as any
  it("ignores a malformed payload", async () => {
    await invoiceRefundSucceeded({ event: {}, container } as any)
    await invoiceRefundSucceeded(ev({ store_id: "s" }))
    await invoiceRefundSucceeded(ev({ refund_request_id: "r" }))
    await invoiceRefundSucceeded(ev({ store_id: 7, refund_request_id: "r" }))
    await invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: null }))
    expect(mocks.ensureCreditNote).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
  it("issues the credit note", async () => {
    mocks.ensureCreditNote.mockResolvedValue({})
    await invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    expect(mocks.ensureCreditNote).toHaveBeenCalledTimes(1)
    expect(mocks.ensureCreditNote).toHaveBeenCalledWith(container, "s", "r")
    expect(error).not.toHaveBeenCalled()
  })
  it("logs a coded refusal without retrying or disclosing the message", async () => {
    mocks.ensureCreditNote.mockRejectedValueOnce(
      new InvoiceError("not_paid", 409, "private refund detail")
    )
    await invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    expect(error.mock.calls).toEqual([
      ["[invoicing] credit_note.failed refund_request_id=r code=not_paid"],
    ])
  })
  it("rethrows the original transient failure for retry and logs only its category", async () => {
    const failure = Object.assign(new Error("private database detail"), {
      code: "ECONNRESET",
    })
    mocks.ensureCreditNote.mockRejectedValueOnce(failure)
    await expect(
      invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    ).rejects.toBe(failure)
    expect(error.mock.calls).toEqual([
      ["[invoicing] credit_note.failed refund_request_id=r code=transient"],
    ])
  })
  it("subscribes to the refund event", () => {
    expect(refundConfig).toEqual({
      event: "ac.refund.succeeded",
      context: { subscriberId: "ac-invoice-refund-succeeded" },
    })
  })
})
