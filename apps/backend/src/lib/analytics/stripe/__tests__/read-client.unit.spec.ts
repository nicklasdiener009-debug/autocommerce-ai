import { REFUND_PAGE, stripeReader } from "../read-client"

/** The read-only adapter over the `stripe` client. */
describe("stripeReader", () => {
  it("expands the balance transaction and pages through refunds", async () => {
    const calls: unknown[][] = []
    const pages = [
      {
        data: [{ id: "re_1", amount: 1, currency: "eur", status: "succeeded" }],
        has_more: true,
      },
      {
        data: [{ id: "re_2", amount: 2, currency: "eur", status: "succeeded" }],
        has_more: true,
      },
      { data: [], has_more: true },
    ]
    const client = {
      paymentIntents: {
        retrieve: async (...a: unknown[]) => (
          calls.push(["pi", ...a]),
          { id: "pi_1" }
        ),
      },
      refunds: {
        list: async (p: unknown) => (calls.push(["re", p]), pages.shift()!),
      },
      checkout: {
        sessions: {
          retrieve: async (...a: unknown[]) => (
            calls.push(["cs", ...a]),
            { id: "cs_1" }
          ),
        },
      },
    }
    const port = stripeReader(client as any)
    expect(await port.retrievePaymentIntent("pi_1")).toEqual({ id: "pi_1" })
    expect((await port.listRefunds("pi_1")).map((r: any) => r.id)).toEqual([
      "re_1",
      "re_2",
    ])
    expect(await port.retrieveCheckoutSession("cs_1")).toEqual({ id: "cs_1" })
    pages.push({ data: [], has_more: false })
    expect(
      await port.listRefundsSince(new Date("2026-12-01T00:00:01.900Z"))
    ).toEqual([])
    expect(calls).toEqual([
      ["pi", "pi_1", { expand: ["latest_charge.balance_transaction"] }],
      ["re", { payment_intent: "pi_1", limit: REFUND_PAGE }],
      [
        "re",
        { payment_intent: "pi_1", limit: REFUND_PAGE, starting_after: "re_1" },
      ],
      [
        "re",
        { payment_intent: "pi_1", limit: REFUND_PAGE, starting_after: "re_2" },
      ],
      ["cs", "cs_1"],
      ["re", { created: { gte: 1796083201 }, limit: REFUND_PAGE }],
    ])
  })
})
