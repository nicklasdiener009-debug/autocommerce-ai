import { refuseCartEditWhilePaying } from "../cart-payment-pending"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

/**
 * B114-08: cart edits are refused with 409 payment_pending while Stripe shows
 * the cart's Checkout Session paid or processing. Query and Stripe are fakes.
 */

const mockRetrieve = jest.fn()
const mockExpire = jest.fn()
let mockNoClient = false
jest.mock("../../../modules/stripe-checkout/client", () => ({
  stripeOptionsFromEnv: () => ({ apiKey: "sk_test_unit" }),
  createStripeClient: () =>
    mockNoClient
      ? null
      : {
          checkout: {
            sessions: { retrieve: mockRetrieve, expire: mockExpire },
          },
        },
}))

const warn = jest.fn()
const info = jest.fn()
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
          : { warn, info },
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

const savedEnv = process.env.AC_ENVIRONMENT
beforeEach(() => {
  mockRetrieve.mockReset()
  mockExpire.mockReset()
  mockExpire.mockResolvedValue({ status: "expired" })
  mockNoClient = false
  warn.mockReset()
  info.mockReset()
  sessions = []
})
afterEach(() => {
  if (savedEnv === undefined) delete process.env.AC_ENVIRONMENT
  else process.env.AC_ENVIRONMENT = savedEnv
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

  it("expires an open (unpaid) session at Stripe before letting the edit through (B126-05)", async () => {
    sessions = [stripeSession("cs_test_open")]
    mockRetrieve.mockResolvedValue({ status: "open", payment_status: "unpaid" })
    const c = call()
    await c.run()
    expect(mockRetrieve).toHaveBeenCalledWith("cs_test_open", {
      expand: ["payment_intent"],
    })
    expect(mockExpire).toHaveBeenCalledWith("cs_test_open")
    // The expire answered before the edit was let through.
    expect(mockExpire.mock.invocationCallOrder[0]).toBeLessThan(
      c.next.mock.invocationCallOrder[0]
    )
    expect(c.next).toHaveBeenCalledTimes(1)
    expect(info.mock.calls.flat().join("\n")).toContain(
      "cart.edit_expired_open_session"
    )
  })

  it("refuses 409 when the shopper pays between the read and the expire (IR-W2-114 M1)", async () => {
    sessions = [stripeSession("cs_test_race")]
    mockRetrieve
      .mockResolvedValueOnce({ status: "open", payment_status: "unpaid" })
      .mockResolvedValueOnce({ status: "complete", payment_status: "paid" })
    mockExpire.mockRejectedValue(new Error("Only open sessions can be expired"))
    const c = call()
    await c.run()
    expect(mockRetrieve).toHaveBeenCalledTimes(2)
    expect(c.next).not.toHaveBeenCalled()
    expect(c.res.status).toHaveBeenCalledWith(409)
    expect(c.res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "payment_pending" })
    )
  })

  it("passes when the failed expire finds the session already expired", async () => {
    sessions = [stripeSession("cs_test_gone")]
    mockRetrieve
      .mockResolvedValueOnce({ status: "open", payment_status: "unpaid" })
      .mockResolvedValueOnce({ status: "expired", payment_status: "unpaid" })
    mockExpire.mockRejectedValue(new Error("Only open sessions can be expired"))
    const c = call()
    await c.run()
    expect(c.next).toHaveBeenCalledTimes(1)
    expect(c.res.status).not.toHaveBeenCalled()
  })

  it("fails closed when the expire fails and the session is still open", async () => {
    sessions = [stripeSession("cs_test_stuck")]
    mockRetrieve.mockResolvedValue({ status: "open", payment_status: "unpaid" })
    mockExpire.mockRejectedValue(new Error("stripe 500"))
    const c = call()
    await expect(c.run()).rejects.toThrow("stripe 500")
    expect(c.next).not.toHaveBeenCalled()
  })

  it("does not expire an already expired session", async () => {
    sessions = [stripeSession("cs_test_old")]
    mockRetrieve.mockResolvedValue({
      status: "expired",
      payment_status: "unpaid",
    })
    const c = call()
    await c.run()
    expect(mockExpire).not.toHaveBeenCalled()
    expect(c.next).toHaveBeenCalledTimes(1)
  })

  it.each(["development", "test", undefined])(
    "passes without a Stripe client in %s",
    async (envName) => {
      if (envName === undefined) delete process.env.AC_ENVIRONMENT
      else process.env.AC_ENVIRONMENT = envName
      mockNoClient = true
      sessions = [stripeSession("cs_test_x")]
      const c = call()
      await c.run()
      expect(c.next).toHaveBeenCalledTimes(1)
    }
  )

  it.each(["staging", "production", "prod"])(
    "fails closed without a Stripe client in %s (IR-W2-114 L1)",
    async (envName) => {
      process.env.AC_ENVIRONMENT = envName
      mockNoClient = true
      sessions = [stripeSession("cs_test_x")]
      const c = call()
      await c.run()
      expect(c.next).not.toHaveBeenCalled()
      expect(c.res.status).toHaveBeenCalledWith(503)
      expect(warn.mock.calls.flat().join("\n")).toContain(
        "cart.edit_refused_stripe_unconfigured"
      )
    }
  )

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
