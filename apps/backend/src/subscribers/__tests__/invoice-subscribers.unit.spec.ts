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
  jest.clearAllMocks()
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
    mocks.ensureInvoice.mockRejectedValueOnce({ code: "seller_not_configured" })
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    mocks.ensureInvoice.mockRejectedValueOnce(new Error("boom"))
    await invoiceOrderPlaced({
      event: { data: { id: "order_1" } },
      container,
    } as any)
    expect(error).toHaveBeenCalledTimes(2)
    expect(error.mock.calls[0][0]).toContain("seller_not_configured")
    expect(error.mock.calls[1][0]).toContain("error")
  })
  it("subscribes to order.placed", () => {
    expect(placedConfig.event).toBe("order.placed")
  })
})

describe("invoice-refund-succeeded", () => {
  const ev = (data: unknown) => ({ event: { data }, container }) as any
  it("ignores a malformed payload", async () => {
    await invoiceRefundSucceeded({ event: {}, container } as any)
    await invoiceRefundSucceeded(ev({ store_id: "s" }))
    await invoiceRefundSucceeded(ev({ refund_request_id: "r" }))
    expect(mocks.ensureCreditNote).not.toHaveBeenCalled()
  })
  it("issues the credit note", async () => {
    mocks.ensureCreditNote.mockResolvedValue({})
    await invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    expect(mocks.ensureCreditNote).toHaveBeenCalledWith(container, "s", "r")
  })
  it("logs a coded refusal without throwing, rethrows a transient failure", async () => {
    mocks.ensureCreditNote.mockRejectedValueOnce(
      new InvoiceError("not_paid" as any, "x")
    )
    await invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    expect(error).toHaveBeenCalledTimes(1)
    mocks.ensureCreditNote.mockRejectedValueOnce(new Error("db down"))
    await expect(
      invoiceRefundSucceeded(ev({ store_id: "s", refund_request_id: "r" }))
    ).rejects.toThrow("db down")
    expect(error.mock.calls[1][0]).toContain("transient")
  })
  it("subscribes to the refund event", () => {
    expect(refundConfig.context?.subscriberId).toBe(
      "ac-invoice-refund-succeeded"
    )
  })
})
