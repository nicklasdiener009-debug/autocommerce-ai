import {
  evaluateRefundRate,
  evaluateShippingChange,
  experimentBody,
  REFUND_LAG_DAYS,
  experimentDesign,
  STORE_LEVEL_VARIANT,
} from "../../../modules/pricing/rules"
import { NO_PROPOSAL_SAMPLE, runPricingAlerts } from "../alerts"
import { container } from "./fakes"
import { NOW, inputs } from "./fixtures"

const S = "acstore_a"
const DESIGN = {
  hypothesis: "A slightly higher price keeps conversion and lifts margin.",
  target_population: "all_visitors",
  period: {
    starts_at: "2027-01-10T00:00:00Z",
    ends_at: "2027-02-10T00:00:00Z",
  },
  guardrails: { min_margin_bp: 2000, max_arm_deviation_bp: 1000 },
  min_evidence: { min_orders_per_arm: 100, min_days: 14 },
  stopping_conditions: ["margin_below_guardrail", "period_end"],
  outcome_analysis: "two_proportion_z",
}

describe("FINAL-03 experiment design (P012-06)", () => {
  it("accepts a complete design and refuses missing or unsafe fields", () => {
    expect(experimentDesign.safeParse(DESIGN).success).toBe(true)
    for (const key of Object.keys(DESIGN))
      expect(
        experimentDesign.safeParse({ ...DESIGN, [key]: undefined }).success
      ).toBe(false)
    const bad: Record<string, unknown>[] = [
      { target_population: "age_over_60" },
      { hypothesis: "short" },
      { stopping_conditions: [] },
      { stopping_conditions: ["period_end", "period_end"] },
      { outcome_analysis: "vibes" },
      { guardrails: { min_margin_bp: -1, max_arm_deviation_bp: 100 } },
      { guardrails: { min_margin_bp: 2000, max_arm_deviation_bp: 0 } },
      { min_evidence: { min_orders_per_arm: 0, min_days: 14 } },
      { extra_field: 1 },
      // period: reversed, over 90 days, shorter than min_days, not a date
      {
        period: {
          starts_at: DESIGN.period.ends_at,
          ends_at: DESIGN.period.starts_at,
        },
      },
      {
        period: {
          starts_at: "2027-01-01T00:00:00Z",
          ends_at: "2027-06-01T00:00:00Z",
        },
      },
      {
        period: {
          starts_at: "2027-01-10T00:00:00Z",
          ends_at: "2027-01-12T00:00:00Z",
        },
      },
      { period: { starts_at: "soon", ends_at: "later" } },
    ]
    for (const b of bad)
      expect([
        b,
        experimentDesign.safeParse({ ...DESIGN, ...b }).success,
      ]).toEqual([b, false])
  })

  it("the experiment body requires the design", () => {
    const body = {
      store_id: S,
      variant_id: "variant_1",
      name: "Price test A",
      metric: "conversion_rate",
      arms: [
        { label: "control", price_minor: 2500 },
        { label: "higher", price_minor: 2700 },
      ],
    }
    expect(experimentBody.safeParse(body).success).toBe(false)
    expect(experimentBody.safeParse({ ...body, design: DESIGN }).success).toBe(
      true
    )
  })
})

describe("FINAL-03 refund-rate and shipping evaluators (P012-07)", () => {
  it("refund rate: threshold, minimum orders and invalid counts", () => {
    expect(
      evaluateRefundRate({ orders: 20, refunded_orders: 3 })
    ).toMatchObject({
      kind: "refund_rate_high",
      severity: "medium",
      details: { rate_bp: 1500, orders: 20, refunded_orders: 3 },
    })
    expect(evaluateRefundRate({ orders: 20, refunded_orders: 2 })).toBeNull()
    expect(evaluateRefundRate({ orders: 19, refunded_orders: 19 })).toBeNull()
    expect(
      evaluateRefundRate({ orders: 100, refunded_orders: 30 })
    ).toMatchObject({ severity: "high", details: { rate_bp: 3000 } })
    for (const s of [
      { orders: 20, refunded_orders: 21 },
      { orders: 20, refunded_orders: -1 },
      { orders: 1.5, refunded_orders: 1 },
      { orders: Number.NaN, refunded_orders: 0 },
    ])
      expect(evaluateRefundRate(s)).toBeNull()
  })

  it("refund rate property: monotone in refunds and always within 0..10000 bp", () => {
    for (const orders of [20, 37, 100, 999]) {
      let prev = -1
      for (let r = 0; r <= orders; r += Math.max(1, Math.floor(orders / 25))) {
        const f = evaluateRefundRate({ orders, refunded_orders: r })
        const bp = f ? (f.details.rate_bp as number) : -1
        if (f) {
          expect(bp).toBeGreaterThanOrEqual(1500)
          expect(bp).toBeLessThanOrEqual(10000)
          expect(bp).toBeGreaterThanOrEqual(prev)
          prev = bp
        } else expect(prev).toBe(-1) // once raised it never drops back as refunds grow
      }
    }
  })

  it("shipping: up and down moves, thresholds, samples and zero baseline", () => {
    const base = {
      recent_count: 10,
      recent_sum_minor: 6900,
      prior_count: 10,
      prior_sum_minor: 6000,
    }
    expect(evaluateShippingChange(base)).toMatchObject({
      kind: "shipping_cost_changed",
      details: { direction: "up", change_bp: 1500 },
    })
    expect(
      evaluateShippingChange({ ...base, recent_sum_minor: 5100 })
    ).toMatchObject({ details: { direction: "down", change_bp: 1500 } })
    expect(
      evaluateShippingChange({ ...base, recent_sum_minor: 6890 })
    ).toBeNull()
    expect(evaluateShippingChange({ ...base, recent_count: 4 })).toBeNull()
    expect(evaluateShippingChange({ ...base, prior_count: 4 })).toBeNull()
    expect(evaluateShippingChange({ ...base, prior_sum_minor: 0 })).toBeNull()
    expect(evaluateShippingChange({ ...base, recent_sum_minor: -1 })).toBeNull()
    // different sample sizes compare means, not sums
    expect(
      evaluateShippingChange({
        recent_count: 20,
        recent_sum_minor: 12000,
        prior_count: 10,
        prior_sum_minor: 6000,
      })
    ).toBeNull()
  })
})

describe("FINAL-03 alert run: missing cost = breach, store-level alerts", () => {
  const priced = (v: string, region: string | null = null) => ({
    variant_id: v,
    region_id: region,
    amount_minor: 2500,
  })
  const snap = (v: string) => ({
    store_id: S,
    variant_id: v,
    region_id: null,
    proposal_id: `pprop_${v}`,
    inputs: inputs(S, v),
    cost_observed_at: NOW,
  })

  const store = {
    id: S,
    market: "nl",
    currency: "eur",
    sales_channel_id: "sc_a",
  }

  it("a priced variant without a proposal gets a holding cost_data_missing alert and an open exception; it resolves with a proposal", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.prices.priced.set(S, [priced("v_np"), priced("v_ok")])
    t.pricing.snapshots = [snap("v_ok")]
    t.prices.prices.set(`${S}|v_ok|`, 2500)
    const first = await runPricingAlerts(t.c, { now: NOW })
    expect(first).toMatchObject({ raised: 1, exceptions: 1 })
    expect(t.pricing.alerts).toHaveLength(1)
    expect(t.pricing.alerts[0]).toMatchObject({
      kind: "cost_data_missing",
      variant_id: "v_np",
      severity: "high",
      details: { reason: "no_proposal" },
    })
    expect(t.exceptions.opened[0]).toMatchObject({
      reason_code: "cost_data_missing",
      store_id: S,
    })
    // again: refreshed, no second exception
    const second = await runPricingAlerts(t.c, { now: NOW })
    expect(second).toMatchObject({ raised: 0, refreshed: 1, exceptions: 0 })
    // a proposal appears: the proposal pass resolves the alert
    t.pricing.snapshots = [snap("v_ok"), snap("v_np")]
    t.prices.prices.set(`${S}|v_np|`, 2500)
    const third = await runPricingAlerts(t.c, { now: NOW })
    expect(third.resolved).toBe(1)
    expect(t.pricing.alerts[0].status).toBe("resolved")
  })

  it("resolves stale no_proposal alerts beyond the first page of 500 (IR-W2-273 L2)", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.prices.priced.set(S, [])
    for (let i = 0; i < 501; i++)
      t.pricing.alerts.push({
        id: `palert_old_${i}`,
        store_id: S,
        variant_id: `v_old_${i}`,
        region_id: null,
        kind: "cost_data_missing",
        status: "open",
        severity: "high",
        dedupe_key: `old-${i}`,
        details: { reason: "no_proposal" },
      })
    const r = await runPricingAlerts(t.c, { now: NOW })
    expect(r.resolved).toBe(501)
    expect(t.pricing.alerts.every((a: any) => a.status === "resolved")).toBe(
      true
    )
  })

  it("the alert resolves when the store price is removed; one store's run does not touch another's", async () => {
    const t = container()
    t.prices.storeList = [
      store,
      { ...store, id: "acstore_b", sales_channel_id: "sc_b" },
    ]
    t.prices.priced.set(S, [priced("v_np")])
    t.prices.priced.set("acstore_b", [priced("v_other")])
    await runPricingAlerts(t.c, { now: NOW })
    expect(
      t.pricing.alerts.map((a: any) => [a.store_id, a.variant_id]).sort()
    ).toEqual([
      [S, "v_np"],
      ["acstore_b", "v_other"],
    ])
    t.prices.priced.set(S, [])
    const r = await runPricingAlerts(t.c, { now: NOW, store_id: S })
    expect(r.resolved).toBe(1)
    expect(
      t.pricing.alerts.find((a: any) => a.store_id === "acstore_b").status
    ).toBe("open")
  })

  it("a failed price list read neither raises nor resolves anything", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.prices.priced.set(S, [priced("v_np")])
    await runPricingAlerts(t.c, { now: NOW })
    t.prices.listFail = true
    const r = await runPricingAlerts(t.c, { now: NOW })
    expect(r).toMatchObject({ raised: 0, resolved: 0, refreshed: 0 })
    expect(t.pricing.alerts[0].status).toBe("open")
  })

  it("refund-rate and shipping alerts are store-level, hold no variant, and resolve when the numbers recover", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.pricing.refunds.set(S, { orders: 40, refunded_orders: 10 })
    t.pricing.shipping.set(S, {
      recent_count: 10,
      recent_sum_minor: 9000,
      prior_count: 10,
      prior_sum_minor: 6000,
    })
    const first = await runPricingAlerts(t.c, { now: NOW })
    expect(first).toMatchObject({ raised: 2, exceptions: 2 })
    expect(
      t.pricing.alerts
        .map((a: any) => [a.kind, a.variant_id, a.region_id])
        .sort()
    ).toEqual([
      ["refund_rate_high", STORE_LEVEL_VARIANT, null],
      ["shipping_cost_changed", STORE_LEVEL_VARIANT, null],
    ])
    expect(t.pricing.alerts[0].details).toMatchObject({
      label: expect.any(String),
    })
    t.pricing.refunds.set(S, { orders: 40, refunded_orders: 2 })
    const second = await runPricingAlerts(t.c, { now: NOW })
    expect(second.resolved).toBe(1)
    expect(
      t.pricing.alerts.find((a: any) => a.kind === "refund_rate_high").status
    ).toBe("resolved")
    expect(
      t.pricing.alerts.find((a: any) => a.kind === "shipping_cost_changed")
        .status
    ).toBe("open")
  })

  it("failed stats reads change nothing; a store without a sales channel skips the refund check", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.pricing.refunds.set(S, { orders: 40, refunded_orders: 10 })
    await runPricingAlerts(t.c, { now: NOW })
    expect(t.pricing.alerts).toHaveLength(1)
    t.pricing.statsFail = true
    const r = await runPricingAlerts(t.c, { now: NOW })
    expect(r).toMatchObject({ raised: 0, resolved: 0 })
    expect(t.pricing.alerts[0].status).toBe("open")
    const u = container()
    u.prices.storeList = [{ ...store, sales_channel_id: null }]
    u.pricing.refunds.set(S, { orders: 40, refunded_orders: 10 })
    expect(await runPricingAlerts(u.c, { now: NOW })).toMatchObject({
      raised: 0,
    })
  })

  it("L1: many unproposed variants open ONE store exception; alerts stay per variant x region and keep holding", async () => {
    const t = container()
    t.prices.storeList = [
      store,
      { ...store, id: "acstore_b", sales_channel_id: "sc_b" },
    ]
    const many = Array.from({ length: 12 }, (_, i) => [
      priced(`v_${i}`),
      priced(`v_${i}`, "reg_nl"),
    ]).flat()
    t.prices.priced.set(S, many)
    t.prices.priced.set("acstore_b", [priced("v_b")])
    const first = await runPricingAlerts(t.c, { now: NOW })
    expect(first).toMatchObject({ raised: 25, exceptions: 2 })
    const mine = t.pricing.alerts.filter((a: any) => a.store_id === S)
    expect(mine).toHaveLength(24)
    for (const a of mine)
      expect(a).toMatchObject({
        kind: "cost_data_missing",
        status: "open",
        details: { reason: "no_proposal" },
      })
    // one exception per store, never another store's
    expect(t.exceptions.opened).toHaveLength(2)
    const exc = t.exceptions.opened.find((e) => e.store_id === S)!
    expect(exc).toMatchObject({
      severity: "high",
      reason_code: "cost_data_missing",
      subject_type: "pricing_store",
      subject_id: S,
      evidence: { reason: "no_proposal", new_held: 24, held_total: 24 },
    })
    expect(
      (exc.evidence as { sample_variant_ids: string[] }).sample_variant_ids
    ).toHaveLength(NO_PROPOSAL_SAMPLE)
    // every alert of the store points at that one exception
    const ids = new Set(mine.map((a: any) => a.exception_id))
    expect(ids.size).toBe(1)
    expect([...ids][0]).toBeTruthy()
    // still a hold: the alert kind is a hold kind for each variant
    expect(new Set(mine.map((a: any) => a.variant_id)).size).toBe(12)

    // next run: nothing new, no exception opened or linked again
    const links = t.pricing.links.length
    const second = await runPricingAlerts(t.c, { now: NOW })
    expect(second).toMatchObject({ raised: 0, refreshed: 25, exceptions: 0 })
    expect(t.pricing.links.length).toBe(links)

    // a new unproposed variant joins the same open exception (deduped)
    t.prices.priced.set(S, [...many, priced("v_new")])
    const third = await runPricingAlerts(t.c, { now: NOW })
    expect(third.raised).toBe(1)
    expect(t.exceptions.opened).toHaveLength(2)
    const added = t.pricing.alerts.find((a: any) => a.variant_id === "v_new")
    expect(added.exception_id).toBe([...ids][0])
  })

  it("L1: a failed exception open still holds (alerts written) and is retried on the next run", async () => {
    const failing = {
      open: async () => {
        throw new Error("exceptions down")
      },
    }
    const t = container({ ops_exception: failing })
    t.prices.storeList = [store]
    t.prices.priced.set(S, [priced("v_a"), priced("v_b")])
    const first = await runPricingAlerts(t.c, { now: NOW })
    expect(first).toMatchObject({ raised: 2, exceptions: 0 })
    expect(
      t.pricing.alerts.every(
        (a: any) => a.status === "open" && a.exception_id === null
      )
    ).toBe(true)
    // port back: the unlinked alerts get the one store exception
    const u = container()
    u.prices.storeList = [store]
    u.prices.priced.set(S, [priced("v_a"), priced("v_b")])
    u.pricing.alerts = t.pricing.alerts
    const second = await runPricingAlerts(u.c, { now: NOW })
    expect(second).toMatchObject({ raised: 0, refreshed: 2, exceptions: 1 })
    expect(u.exceptions.opened).toHaveLength(1)
    expect(u.exceptions.opened[0].evidence).toMatchObject({ new_held: 2 })
    expect(new Set(u.pricing.alerts.map((a: any) => a.exception_id)).size).toBe(
      1
    )
  })

  it("L3: the refund rate reads a lagged window (orders 15 to 45 days old), not the last 30 days", async () => {
    const t = container()
    t.prices.storeList = [store]
    t.pricing.refunds.set(S, { orders: 40, refunded_orders: 10 })
    await runPricingAlerts(t.c, { now: NOW })
    expect(t.pricing.refundCalls).toHaveLength(1)
    const [sid, channel, since, until] = t.pricing.refundCalls[0]
    const day = 86_400_000
    expect([sid, channel]).toEqual([S, "sc_a"])
    expect(REFUND_LAG_DAYS).toBe(15)
    expect(NOW.getTime() - until!.getTime()).toBe(15 * day)
    expect(NOW.getTime() - since.getTime()).toBe(45 * day)
    const alert = t.pricing.alerts.find(
      (a: any) => a.kind === "refund_rate_high"
    )
    expect(alert.details).toMatchObject({ window_days: 30, lag_days: 15 })
  })
})
