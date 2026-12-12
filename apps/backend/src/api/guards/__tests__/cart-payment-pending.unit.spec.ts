import { refuseCartEditWhilePaying } from "../cart-payment-pending"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

/**
 * B114-08: cart edits are refused with 409 payment_pending while Stripe shows
 * the cart's Checkout Session paid or processing. Query and Stripe are fakes.
 */

const mockRetrieve = jest.fn()
jest.mock("../../../modules/stripe-checkout/client", () => ({
  stripeOptionsFromEnv: () => ({ apiKey: "sk_test_unit" }),
  createStripeClient: () => ({
    checkout: { sessions: { retrieve: mockRetrieve } },
  }),
}))

const warn = jest.fn()
let sessions: any[] | undefined

function call(id: string | undefined = "cart_1", path = `/store/carts/${id}`) {
  const req: any = {
    path,
    params: id ? { id } : {},
    scope: {
      resolve: (key: string) =>
        key === "query"
          ? {
              graph: async () => ({
                data:
                  sessions === undefined
                    ? []
                    : [
                        {
                          id,
                          payment_collection: { payment_sessions: sessions },
                        },
                      ],
              }),
            }
          : { warn },
    },
  }
  const res: any = {
    status: jest.fn(() => res),
    json: jest.fn(() => res),
  }
  const next = jest.fn()
  return {
    req,
    res,
    next,
    run: () => refuseCartEditWhilePaying(req, res, next),
  }
}

const stripeSession = (csId: string) => ({
  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
  data: { checkout_session_id: csId },
})

beforeEach(() => {
  mockRetrieve.mockReset()
  warn.mockReset()
  sessions = []
})

describe("refuseCartEditWhilePaying (B114-08)", () => {
  it("passes carts without a Stripe session, without calling Stripe", async () => {
    for (const s of [
      undefined,
      [],
      [{ provider_id: "pp_system_default", data: {} }],
    ]) {
      sessions = s as any
      const c = call()
      await c.run()
      expect(c.next).toHaveBeenCalledTimes(1)
      expect(c.res.status).not.toHaveBeenCalled()
    }
    const noId = call(undefined)
    await noId.run()
    expect(noId.next).toHaveBeenCalled()
    expect(mockRetrieve).not.toHaveBeenCalled()
  })

  it("passes an open (unpaid) session", async () => {
    sessions = [stripeSession("cs_test_open")]
    mockRetrieve.mockResolvedValue({ status: "open", payment_status: "unpaid" })
    const c = call()
    await c.run()
    expect(c.next).toHaveBeenCalled()
    expect(mockRetrieve).toHaveBeenCalledWith("cs_test_open", {
      expand: ["payment_intent"],
    })
  })

  it("passes a completed session whose async payment already failed", async () => {
    sessions = [stripeSession("cs_test_failed")]
    mockRetrieve.mockResolvedValue({
      status: "complete",
      payment_status: "unpaid",
      payment_intent: { status: "requires_payment_method" },
    })
    const c = call()
    await c.run()
    expect(c.next).toHaveBeenCalled()
  })

  it.each([
    ["paid", { status: "complete", payment_status: "paid" }],
    [
      "processing",
      {
        status: "complete",
        payment_status: "unpaid",
        payment_intent: { status: "processing" },
      },
    ],
  ])("refuses 409 payment_pending when a session is %s", async (_n, cs) => {
    sessions = [stripeSession("cs_test_old"), stripeSession("cs_test_paid")]
    mockRetrieve.mockImplementation(async (id: string) =>
      id === "cs_test_paid" ? cs : { status: "expired" }
    )
    const c = call()
    await c.run()
    expect(c.next).not.toHaveBeenCalled()
    expect(c.res.status).toHaveBeenCalledWith(409)
    expect(c.res.json).toHaveBeenCalledWith({
      code: "payment_pending",
      message: "A payment for this cart is already being confirmed",
    })
    const line = warn.mock.calls.flat().join("\n")
    expect(line).toContain("cart.edit_refused_payment_pending")
    expect(line).toContain("cart_1")
  })

  it("leaves /complete to the AG6-02 block (always 404)", async () => {
    sessions = [stripeSession("cs_test_paid")]
    mockRetrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    })
    const c = call("cart_1", "/store/carts/cart_1/complete")
    await c.run()
    expect(c.next).toHaveBeenCalled()
    expect(mockRetrieve).not.toHaveBeenCalled()
  })

  it("fails closed when Stripe cannot be reached", async () => {
    sessions = [stripeSession("cs_test_x")]
    mockRetrieve.mockRejectedValue(new Error("network"))
    const c = call()
    await expect(c.run()).rejects.toThrow("network")
    expect(c.next).not.toHaveBeenCalled()
  })
})
