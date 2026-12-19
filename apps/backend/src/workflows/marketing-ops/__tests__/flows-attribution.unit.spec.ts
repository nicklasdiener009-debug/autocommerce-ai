import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"
import {
  attributionFlow,
  confirmFlow,
  experimentFlow,
  spendOf,
  type FlowCtx,
} from "../flows"
import { MARKETING_MAILER_KEY, MARKETING_ORDER_FACTS_KEY } from "../sources"

const NOW = new Date("2026-03-10T12:00:00Z")
const ADMIN = { type: "admin", id: "u1" } as const

const camp = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  currency: "eur",
  budget_versions: [],
  ...over,
})

function world(opts: {
  campaigns?: any[]
  conversions?: any[]
  orders?: Record<string, any>
  extra?: Record<string, unknown>
  plan?: any
  creatives?: any[]
}) {
  const svc: any = {
    findCampaigns: jest.fn(async () => ({ campaigns: opts.campaigns ?? [] })),
    providerConversions: jest.fn(async () => opts.conversions ?? []),
    consentStep: jest.fn(async () => ({ status: "granted", written: true })),
    getPlan: jest.fn(
      async () => opts.plan ?? { economics: { break_even_cac_minor: 500 } }
    ),
    creativesOfPlan: jest.fn(async () => opts.creatives ?? []),
    addProposal: jest.fn(async (_s: string, p: any) => p),
  }
  const reads: string[][] = []
  const map: Record<string, unknown> = {
    [MARKETING_OPS_MODULE]: svc,
    [MARKETING_ORDER_FACTS_KEY]: {
      read: async (ids: string[]) => {
        reads.push(ids)
        return new Map(ids.map((i) => [i, opts.orders?.[i] ?? null]))
      },
    },
    ...(opts.extra ?? {}),
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`not registered: ${k}`)
      return map[k]
    },
  }
  const ctx: FlowCtx = { container, store_id: "s1", actor: ADMIN, now: NOW }
  return { svc, ctx, reads }
}

const paid = (
  order_id: string,
  net: number,
  over: Record<string, unknown> = {}
) => ({
  order_id,
  store_id: "s1",
  paid_verified: true,
  net_sales_minor: net,
  currency: "eur",
  ...over,
})
const claim = (campaign_id: string, order_id: string) => ({
  record_type: "order_claim",
  campaign_id,
  order_id,
})

describe("attributionFlow", () => {
  it("counts only paid orders of this store and currency; others are listed by reason", async () => {
    const { ctx, reads } = world({
      campaigns: [camp("c1"), camp("c2")],
      conversions: [
        claim("c1", "o_ok"),
        claim("c1", "o_missing"),
        claim("c1", "o_unpaid"),
        claim("c1", "o_other"),
        claim("c1", "o_usd"),
        {
          record_type: "aggregate",
          campaign_id: "c1",
          conversions: 99,
          value_minor: 99999,
          currency: "eur",
          kind: "mock",
        },
      ],
      orders: {
        o_ok: paid("o_ok", 4000),
        o_unpaid: paid("o_unpaid", 1, { paid_verified: false }),
        o_other: paid("o_other", 1, { store_id: "s2" }),
        o_usd: paid("o_usd", 1, { currency: "usd" }),
      },
    })
    const r = await attributionFlow(ctx, {})
    expect(r.causal).toBe(false)
    expect(r.orders).toEqual({
      claimed: 5,
      verified_paid: 1,
      contested: 0,
      unverified: {
        not_found: 1,
        not_paid: 1,
        other_store: 1,
        currency_mismatch: 1,
      },
    })
    // Only claims are looked up as orders; aggregates carry no order id.
    expect(reads).toEqual([
      ["o_ok", "o_missing", "o_unpaid", "o_other", "o_usd"],
    ])
    expect(JSON.stringify(r)).toContain("4000")
  })

  it("labels mixed provider totals simulated without changing verified sales or live-only estimates", async () => {
    const live = {
      record_type: "aggregate",
      kind: "live",
      currency: "eur",
      conversions: 2,
      value_minor: 300,
    }
    const { ctx, reads } = world({
      campaigns: [camp("c1"), camp("c2")],
      conversions: [
        {
          ...live,
          campaign_id: "c1",
          kind: "mock",
          conversions: 1,
          value_minor: 100,
        },
        { ...live, campaign_id: "c1" },
        { ...live, campaign_id: "c2" },
        claim("c1", "o1"),
      ],
      orders: { o1: paid("o1", 750) },
    })
    const r = await attributionFlow(ctx, {})
    expect(reads).toEqual([["o1"]])
    expect(r.campaigns).toMatchObject([
      {
        campaign_id: "c1",
        provider_reported: {
          conversions: 3,
          value_minor: 400,
          label: "simulated",
        },
        verified: { orders: 1, net_sales_minor: 750, label: "actual" },
      },
      {
        campaign_id: "c2",
        provider_reported: {
          conversions: 2,
          value_minor: 300,
          label: "estimated",
        },
        verified: { orders: 0, net_sales_minor: 0 },
      },
    ])
  })

  it("an order claimed by two campaigns is contested and credited to neither", async () => {
    const { ctx } = world({
      campaigns: [camp("c1"), camp("c2")],
      conversions: [claim("c1", "o1"), claim("c2", "o1")],
      orders: { o1: paid("o1", 7777) },
    })
    const r = await attributionFlow(ctx, {})
    expect(r.orders.verified_paid).toBe(1)
    expect(r.orders.contested).toBe(1)
    expect(JSON.stringify(r.campaigns)).not.toContain("7777")
  })

  it("campaign_ids narrows the set; the plan filter and store scope reach the module", async () => {
    const { ctx, svc } = world({
      campaigns: [camp("c1"), camp("c2", { currency: "gbp" })],
    })
    await attributionFlow(ctx, { plan_id: "p1", campaign_ids: ["c2"] })
    expect(svc.findCampaigns).toHaveBeenCalledWith(
      "s1",
      { plan_id: "p1" },
      { limit: 100 }
    )
    expect(svc.providerConversions).toHaveBeenCalledWith("s1", {
      campaign_ids: ["c2"],
    })
  })

  it("with no campaigns it answers zeroes in euro without calling the order source for ids", async () => {
    const { ctx, reads } = world({})
    const r = await attributionFlow(ctx, {})
    expect(r.currency).toBe("eur")
    expect(r.campaigns).toEqual([])
    expect(r.orders.claimed).toBe(0)
    expect(reads).toEqual([[]])
  })
})

describe("spendOf", () => {
  it("ignores released reservations and is complete only when all counted ones are confirmed", () => {
    const v = (state: string, confirmed_minor: number | null) => ({
      state,
      confirmed_minor,
    })
    expect(spendOf(camp("c", { budget_versions: [] }))).toMatchObject({
      amount_minor: 0,
      complete: false,
    })
    expect(
      spendOf(
        camp("c", {
          budget_versions: [v("confirmed", 100), v("released", 900)],
        })
      )
    ).toMatchObject({ amount_minor: 100, complete: true })
    expect(
      spendOf(
        camp("c", {
          budget_versions: [v("confirmed", 100), v("committed", null)],
        })
      )
    ).toMatchObject({ amount_minor: 100, complete: false })
  })
})

describe("confirmFlow", () => {
  const input = { subject_key: "msub_" + "a".repeat(64), token: "t".repeat(20) }

  it("steps the consent with the token and a simulated flag, without evidence", async () => {
    const { ctx, svc } = world({})
    await confirmFlow(ctx.container, "s1", input)
    expect(svc.consentStep).toHaveBeenCalledWith(
      "s1",
      input.subject_key,
      "marketing_email",
      { kind: "confirm", token: input.token },
      { type: "customer", id: "double_opt_in_link" },
      null,
      true
    )
  })

  it("a bound live mailer is never honoured: confirmation stays simulated", async () => {
    const live = { kind: "live", send: jest.fn() }
    const { ctx, svc } = world({ extra: { [MARKETING_MAILER_KEY]: live } })
    await confirmFlow(ctx.container, "s1", input)
    expect(svc.consentStep.mock.calls[0][6]).toBe(true)
    expect(live.send).not.toHaveBeenCalled()
  })

  it("a refused token propagates the module's error", async () => {
    const { ctx, svc } = world({})
    svc.consentStep.mockRejectedValue(
      Object.assign(new Error("bad token"), {
        code: "invalid_token",
        status: 403,
      })
    )
    await expect(confirmFlow(ctx.container, "s1", input)).rejects.toMatchObject(
      {
        code: "invalid_token",
      }
    )
  })
})

describe("experimentFlow design errors", () => {
  const arms = [
    { creative_id: "a", split_bp: 5000 },
    { creative_id: "b", split_bp: 5000 },
  ]
  const approved = [
    { id: "a", status: "approved" },
    { id: "b", status: "approved" },
  ]

  it("an invalid design is a 400 invalid_experiment and nothing is stored", async () => {
    const { ctx, svc } = world({ creatives: approved })
    for (const bad of [
      { arms: [arms[0], { creative_id: "b", split_bp: 4000 }], max_days: 14 },
      { arms, max_days: 3 },
      { arms: [arms[0], arms[0]], max_days: 14 },
      { arms, max_days: 14, min_orders_per_arm: 1 },
    ]) {
      await expect(
        experimentFlow(ctx, "p1", {
          hypothesis_code: "price_test",
          metric: "verified_paid_orders",
          ...bad,
        })
      ).rejects.toMatchObject({ code: "invalid_experiment", status: 400 })
    }
    expect(svc.addProposal).not.toHaveBeenCalled()
  })

  it("every arm needs an approved creative of the plan (409), checked before the design", async () => {
    const { ctx, svc } = world({
      creatives: [
        { id: "a", status: "approved" },
        { id: "b", status: "draft" },
      ],
    })
    await expect(
      experimentFlow(ctx, "p1", {
        hypothesis_code: "price_test",
        metric: "verified_paid_orders",
        arms,
        max_days: 14,
      })
    ).rejects.toMatchObject({ code: "creative_not_approved", status: 409 })
    expect(svc.addProposal).not.toHaveBeenCalled()
  })
})
