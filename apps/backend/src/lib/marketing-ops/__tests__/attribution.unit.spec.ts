import fc from "fast-check"
import {
  NOT_CAUSAL_NOTICE,
  claimStatus,
  summariseAttribution,
  type VerifiedOrder,
} from "../attribution"

const order = (
  id: string,
  over: Partial<VerifiedOrder> = {}
): VerifiedOrder => ({
  order_id: id,
  store_id: "sc_a",
  paid_verified: true,
  net_sales_minor: 1000,
  currency: "eur",
  ...over,
})

describe("attribution", () => {
  it("keeps provider-reported apart from verified, dedupes by order and never claims cause", () => {
    const orders = new Map<string, VerifiedOrder | null>([
      ["o1", order("o1")],
      ["o2", order("o2", { net_sales_minor: 2000 })],
      ["o3", order("o3", { paid_verified: false })],
      ["o4", null],
      ["o5", order("o5", { store_id: "sc_b" })],
      ["o6", order("o6", { currency: "usd" })],
    ])
    const s = summariseAttribution({
      store_id: "sc_a",
      currency: "eur",
      campaign_ids: ["c1", "c2", "c1"],
      aggregates: [
        {
          campaign_id: "c1",
          conversions: 10,
          value_minor: 50_000,
          currency: "eur",
          kind: "mock",
        },
        {
          campaign_id: "c1",
          conversions: 1,
          value_minor: 1,
          currency: "usd",
          kind: "mock",
        },
        {
          campaign_id: "c2",
          conversions: 2,
          value_minor: 3000,
          currency: "eur",
          kind: "live",
        },
      ],
      claims: [
        { campaign_id: "c1", order_id: "o1" },
        { campaign_id: "c1", order_id: "o1" },
        { campaign_id: "c1", order_id: "o2" },
        { campaign_id: "c2", order_id: "o2" },
        { campaign_id: "c1", order_id: "o3" },
        { campaign_id: "c1", order_id: "o4" },
        { campaign_id: "c2", order_id: "o5" },
        { campaign_id: "c2", order_id: "o6" },
      ],
      orders,
      spend: [
        {
          campaign_id: "c1",
          amount_minor: 500,
          currency: "eur",
          complete: true,
          kind: "mock",
        },
        {
          campaign_id: "c2",
          amount_minor: 800,
          currency: "eur",
          complete: false,
          kind: "mock",
        },
      ],
    })
    expect(s.causal).toBe(false)
    expect(s.notice).toBe(NOT_CAUSAL_NOTICE)
    expect(s.orders).toEqual({
      claimed: 6,
      verified_paid: 2,
      contested: 1,
      unverified: {
        not_found: 1,
        not_paid: 1,
        other_store: 1,
        currency_mismatch: 1,
      },
    })
    const [c1, c2] = s.campaigns
    expect(c1).toMatchObject({
      campaign_id: "c1",
      provider_reported: {
        conversions: 10,
        value_minor: 50_000,
        label: "simulated",
        source: "provider_reported",
      },
      verified: { orders: 1, net_sales_minor: 1000, label: "actual" },
      contested_orders: 1,
      spend: { amount_minor: 500, label: "simulated" },
      verified_roas_bp: 20000,
      verified_roas_reason: "ok",
    })
    expect(c2).toMatchObject({
      provider_reported: { conversions: 2, label: "estimated" },
      verified: { orders: 0, net_sales_minor: 0 },
      spend: { amount_minor: 800, label: "pending" },
      verified_roas_bp: null,
      verified_roas_reason: "spend_pending",
    })
  })

  it.each([false, true])(
    "labels mixed totals independently of row order (reverse=%s)",
    (reverse) => {
      const live = { campaign_id: "c1", currency: "eur", kind: "live" } as const
      const mock = { ...live, kind: "mock" } as const
      const rows = [
        live,
        mock,
        { ...live, campaign_id: "c2" },
        { ...mock, campaign_id: "c2", currency: "usd" },
      ]
      if (reverse) rows.reverse()
      const input = {
        store_id: "sc_a",
        currency: "eur",
        campaign_ids: ["c1", "c2", "c3"],
        aggregates: rows.map((row) => ({
          ...row,
          conversions: row.kind === "mock" ? 2 : 1,
          value_minor: row.kind === "mock" ? 700 : 300,
        })),
        claims: [{ campaign_id: "c1", order_id: "o1" }],
        orders: new Map([["o1", order("o1")]]),
        spend: rows.map((row) => ({
          ...row,
          amount_minor: row.kind === "mock" ? 300 : 200,
          complete: true,
        })),
      }
      const [mixed, actual, empty] = summariseAttribution(input).campaigns
      expect(mixed).toMatchObject({
        provider_reported: {
          conversions: 3,
          value_minor: 1000,
          label: "simulated",
        },
        verified: { orders: 1, net_sales_minor: 1000, label: "actual" },
        spend: { amount_minor: 500, label: "simulated" },
        verified_roas_bp: 20000,
      })
      expect(actual).toMatchObject({
        provider_reported: {
          conversions: 1,
          value_minor: 300,
          label: "estimated",
        },
        spend: { amount_minor: 200, label: "actual" },
      })
      expect(empty).toMatchObject({
        provider_reported: {
          conversions: 0,
          value_minor: 0,
          label: "simulated",
        },
        spend: null,
      })
      const pending = summariseAttribution({
        ...input,
        spend: input.spend.map((row) => ({
          ...row,
          complete: row.kind === "live",
        })),
      }).campaigns[0]
      expect(pending).toMatchObject({
        spend: { amount_minor: 500, label: "pending" },
        verified_roas_bp: null,
        verified_roas_reason: "spend_pending",
      })
    }
  )

  it("reports no ROAS without spend", () => {
    const s = summariseAttribution({
      store_id: "sc_a",
      currency: "eur",
      campaign_ids: ["c1", "c2"],
      aggregates: [],
      claims: [],
      orders: new Map(),
      spend: [
        {
          campaign_id: "c2",
          amount_minor: 0,
          currency: "eur",
          complete: true,
          kind: "live",
        },
      ],
    })
    expect(s.campaigns.map((c) => [c.spend, c.verified_roas_reason])).toEqual([
      [null, "no_spend"],
      [{ amount_minor: 0, label: "actual" }, "no_spend"],
    ])
  })

  it("claimStatus order of checks", () => {
    expect(claimStatus(null, "a", "eur")).toBe("not_found")
    expect(
      claimStatus(
        order("x", { store_id: "b", paid_verified: false }),
        "sc_a",
        "eur"
      )
    ).toBe("other_store")
  })

  it("property: an order counts at most once however often it is claimed", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            campaign_id: fc.constantFrom("c1", "c2", "c3"),
            order_id: fc.constantFrom("o1", "o2", "o3", "o4"),
          }),
          { maxLength: 40 }
        ),
        (claims) => {
          const orders = new Map(
            ["o1", "o2", "o3", "o4"].map((id) => [id, order(id)])
          )
          const s = summariseAttribution({
            store_id: "sc_a",
            currency: "eur",
            campaign_ids: ["c1", "c2", "c3"],
            aggregates: [],
            claims,
            orders,
            spend: [],
          })
          const credited = s.campaigns.reduce(
            (n, c) => n + c.verified.orders,
            0
          )
          const distinct = new Set(claims.map((c) => c.order_id)).size
          return (
            credited + s.orders.contested === distinct &&
            s.orders.verified_paid === distinct
          )
        }
      )
    )
  })
})
