import fc from "fast-check"
import { NOW, costModel, inputs } from "./fixtures"
import {
  alertDedupeKey,
  applyIdempotencyKey,
  applyParams,
  changeBp,
  canonicalJson,
  checkProposal,
  costMaxAgeS,
  costProfileBody,
  createProposalBody,
  inputsHash,
  evaluateAlerts,
  experimentBody,
  majorToMinor,
  marginAt,
  priceKey,
  riskOf,
} from "../../../modules/pricing/rules"

const check = (over: Partial<Parameters<typeof checkProposal>[0]> = {}) =>
  checkProposal({
    source: "admin",
    inputs: inputs(),
    current_minor: 2500,
    proposed_minor: 2700,
    last_change_at: null,
    cost_observed_at: NOW.toISOString(),
    now: NOW,
    ...over,
  })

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

describe("majorToMinor", () => {
  it.each([
    [25, 2500],
    [25.5, 2550],
    ["25.95", 2595],
    ["25.950", 2595],
    ["0", 0],
    [0.07, 7],
  ])("%p -> %p", (v, out) => expect(majorToMinor(v)).toBe(out))

  it.each([
    [-1],
    ["25.955"],
    ["abc"],
    [1e21],
    [Number.NaN],
    [null],
    [{}],
    ["21474837"],
  ])("rejects %p", (v) => expect(majorToMinor(v)).toBeNull())

  it("round-trips every minor amount through its major decimal (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_147_483_647 }), (minor) => {
        const s = `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`
        expect(majorToMinor(s)).toBe(minor)
        expect(majorToMinor(Number(s))).toBe(minor)
      })
    )
  })

  it("honours the exponent", () => {
    expect(majorToMinor("12", 0)).toBe(12)
    expect(majorToMinor("12.5", 0)).toBeNull()
  })
})

describe("keys and params", () => {
  it("builds stable keys", () => {
    expect(priceKey("s", "v", null)).toBe("s|v|")
    expect(priceKey("s", "v", "reg")).toBe("s|v|reg")
    expect(applyIdempotencyKey("pprop_1", 2)).toBe("price.apply:pprop_1:2")
    expect(alertDedupeKey("s", "v", null, "cost_data_missing")).toBe(
      "pricing:cost_data_missing:s|v|"
    )
  })

  it("binds the price change, margins, rule results and the inputs hash", () => {
    const pre = check()
    if (!pre.ok) throw new Error("fixture must pass")
    const p = {
      store_id: "s",
      variant_id: "v",
      region_id: null,
      currency: "eur",
      current_minor: 2500,
      proposed_minor: 2700,
      inputs: inputs(),
      cost_observed_at: NOW,
      preview: pre.preview,
    }
    const params = applyParams(p)
    expect(params).toMatchObject({
      store_id: "s",
      variant_id: "v",
      region_id: null,
      currency: "eur",
      expected_current_minor: 2500,
      new_minor: 2700,
      old_margin_bp: pre.preview.old_margin_bp,
      new_margin_bp: pre.preview.new_margin_bp,
      min_margin_bp: 2000,
      rule_set_version: "rules-fixture-1",
      cost_observed_at: NOW.toISOString(),
      cost_sources: null,
      inputs_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(params.rule_results).toEqual(pre.preview.rule_results)
    // Any change of the inputs or the cost time changes the hash.
    const i = inputs()
    i.rule_set = { ...i.rule_set, min_contribution_margin_bp: 2100 }
    expect(applyParams({ ...p, inputs: i }).inputs_hash).not.toBe(
      params.inputs_hash
    )
    expect(
      applyParams({ ...p, cost_observed_at: new Date(NOW.getTime() - 1) })
        .inputs_hash
    ).not.toBe(params.inputs_hash)
  })

  it("the inputs hash ignores key order (jsonb round trip)", () => {
    const i = inputs()
    const reordered = JSON.parse(canonicalJson(i)) as typeof i
    const shuffled = Object.fromEntries(Object.entries(i).reverse()) as typeof i
    expect(inputsHash(shuffled, NOW)).toBe(inputsHash(i, NOW))
    expect(inputsHash(reordered, NOW)).toBe(inputsHash(i, NOW))
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe(
      '{"a":[1,{"d":2}],"b":1}'
    )
  })

  it("cost max age from the environment, default 24 h", () => {
    expect(costMaxAgeS({ PRICING_COST_MAX_AGE_S: "60" })).toBe(60)
    expect(costMaxAgeS({ PRICING_COST_MAX_AGE_S: "x" })).toBe(86400)
    expect(costMaxAgeS({})).toBe(86400)
  })

  it("risk and change", () => {
    expect(riskOf(1000)).toBe("high")
    expect(riskOf(-300)).toBe("medium")
    expect(riskOf(299)).toBe("low")
    expect(changeBp(2500, 2700)).toBe(800)
    expect(changeBp(2500, 2499)).toBe(-4)
  })
})

describe("marginAt", () => {
  it("is the contribution margin at the given price, null when costs are incomplete", () => {
    const ok = marginAt(inputs(), 2500, NOW).margin_bp as number
    expect(ok).toBeGreaterThan(2000)
    expect(marginAt(inputs(), 1500, NOW).margin_bp).toBeLessThan(2000)
    const missing = inputs()
    missing.cost_model = costModel("acstore_a", "variant_1", {
      supplier_cost: null,
    })
    expect(marginAt(missing, 2500, NOW).margin_bp).toBeNull()
  })
})

describe("checkProposal", () => {
  it("accepts a compliant admin price and builds the preview", () => {
    const r = check()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.preview).toMatchObject({
      old_minor: 2500,
      new_minor: 2700,
      currency: "eur",
      change_bp: 800,
      min_margin_bp: 2000,
      rule_set_version: "rules-fixture-1",
      label: "estimated",
      risk: "medium",
      cost_observed_at: NOW.toISOString(),
    })
    expect(r.preview.labels).toContain("TEST CONFIGURATION")
    expect(r.preview.new_margin_bp! > r.preview.old_margin_bp!).toBe(true)
    expect(r.preview.rule_results).toEqual([
      { rule: "margin_minimum", result: "pass" },
      { rule: "min_price", result: "not_applicable" },
      { rule: "max_price", result: "not_applicable" },
      { rule: "max_step", result: "pass" },
      { rule: "cooldown", result: "pass" },
    ])
  })

  it("lists each rule's result for the approver, also on refusal", () => {
    const r = check({ proposed_minor: 3100 })
    if (r.ok) throw new Error("must fail")
    expect(r.preview?.rule_results).toContainEqual({
      rule: "max_step",
      result: "fail",
    })
    const rb = check({ source: "rollback" })
    if (!rb.ok) throw new Error("must pass")
    expect(rb.preview.rule_results).toContainEqual({
      rule: "cooldown",
      result: "not_applicable",
    })
  })

  it.each([
    ["no_change", { proposed_minor: 2500 }],
    ["margin_below_minimum", { proposed_minor: 1500, current_minor: 1600 }],
    ["change_exceeds_max_step", { proposed_minor: 3100 }],
  ])("refuses %s", (code, over) => {
    const r = check(over as any)
    expect(r).toMatchObject({ ok: false, code })
  })

  it("refuses unknown margins with the cost reasons", () => {
    const i = inputs()
    i.cost_model = costModel("acstore_a", "variant_1", {
      supplier_shipping: null,
    })
    const r = check({ inputs: i })
    expect(r).toMatchObject({ ok: false, code: "margin_unknown" })
    if (r.ok) return
    expect(r.reason_codes).toContain("cost_incomplete")
    expect(r.reason_codes.some((c) => c.startsWith("competitor_"))).toBe(false)
  })

  it("applies price bounds to every source", () => {
    const i = inputs()
    i.rule_set = {
      ...i.rule_set,
      currency: "eur",
      min_price_minor: 2600,
      max_price_minor: 2650,
    }
    expect(check({ inputs: i, proposed_minor: 2550 })).toMatchObject({
      code: "below_min_price",
    })
    expect(
      check({ inputs: i, proposed_minor: 2700, source: "rollback" })
    ).toMatchObject({
      code: "above_max_price",
    })
  })

  it("keeps the cooldown and step for admins but not for rollbacks", () => {
    const i = inputs()
    i.rule_set = { ...i.rule_set, min_hours_between_changes: 24 }
    const recent = new Date(NOW.getTime() - 3600_000)
    expect(check({ inputs: i, last_change_at: recent })).toMatchObject({
      code: "cooldown_active",
    })
    expect(
      check({
        inputs: i,
        last_change_at: new Date(NOW.getTime() - 25 * 3600_000),
      }).ok
    ).toBe(true)
    expect(check({ source: "rollback", proposed_minor: 3100 }).ok).toBe(true)
  })
})

describe("evaluateAlerts", () => {
  const base = {
    inputs: inputs(),
    cost_observed_at: NOW,
    current_minor: 2500,
    now: NOW,
    cost_max_age_s: 3600,
  }

  it("finds nothing for a compliant price with fresh data", () => {
    expect(evaluateAlerts(base)).toEqual([])
  })

  it("margin under the minimum", () => {
    expect(evaluateAlerts({ ...base, current_minor: 1500 })).toEqual([
      expect.objectContaining({
        kind: "margin_below_minimum",
        severity: "high",
      }),
    ])
  })

  it("missing and stale cost data", () => {
    const i = inputs()
    i.cost_model = costModel("acstore_a", "variant_1", { supplier_cost: null })
    expect(evaluateAlerts({ ...base, inputs: i })).toEqual([
      expect.objectContaining({
        kind: "cost_data_missing",
        details: expect.objectContaining({ reason: "cost_incomplete" }),
      }),
    ])
    const old = new Date(NOW.getTime() - 7200_000)
    expect(evaluateAlerts({ ...base, cost_observed_at: old })[0]).toMatchObject(
      {
        kind: "cost_data_missing",
        details: { reason: "cost_stale", age_s: 7200 },
      }
    )
    const future = new Date(NOW.getTime() + 1000)
    expect(evaluateAlerts({ ...base, cost_observed_at: future })[0].kind).toBe(
      "cost_data_missing"
    )
  })

  it("stale exchange rate", () => {
    const rate = {
      base: "gbp" as const,
      quote: "eur" as const,
      rate_ppm: 920000,
      source: "simulation",
      observed_at: "2026-12-09T12:00:00.000Z",
      version: "sim-1",
    }
    expect(
      evaluateAlerts({
        ...base,
        inputs: inputs("acstore_a", "variant_1", { exchange_rate: rate }),
      })
    ).toEqual([expect.objectContaining({ kind: "exchange_rate_stale" })])
    const fresh = { ...rate, observed_at: "2026-12-11T11:00:00.000Z" }
    expect(
      evaluateAlerts({
        ...base,
        inputs: inputs("acstore_a", "variant_1", { exchange_rate: fresh }),
      })
    ).toEqual([])
  })
})

describe("request schemas", () => {
  const body = {
    store_id: "acstore_a",
    variant_id: "variant_1",
    mode: "admin",
    proposed_minor: 2700,
    reason_code: "supplier_cost_up",
  }

  it("admin mode needs a price and a reason code; recommendation takes neither", () => {
    expect(createProposalBody.safeParse(body).success).toBe(true)
    expect(
      createProposalBody.safeParse({ ...body, reason_code: undefined }).success
    ).toBe(false)
    expect(
      createProposalBody.safeParse({ ...body, reason_code: "Free text!" })
        .success
    ).toBe(false)
    expect(
      createProposalBody.safeParse({
        ...body,
        mode: "recommendation",
        proposed_minor: undefined,
        reason_code: undefined,
      }).success
    ).toBe(true)
    expect(
      createProposalBody.safeParse({ ...body, mode: "recommendation" }).success
    ).toBe(false)
  })

  it("rejects caller-supplied cost data, rules, evidence and unknown keys (SEC-W2-01)", () => {
    for (const extra of [
      { inputs: inputs() },
      { cost_observed_at: NOW.toISOString() },
      { cost_model: inputs().cost_model },
      { rule_set: inputs().rule_set },
      { evidence: inputs().evidence },
      { extra: 1 },
    ])
      expect(createProposalBody.safeParse({ ...body, ...extra }).success).toBe(
        false
      )
    expect(
      createProposalBody.safeParse({ ...body, supplier_offer_id: "soffer_1" })
        .success
    ).toBe(true)
  })

  it("cost profile: shipping required, D-030 floor, closed components", () => {
    const profile = {
      store_id: "acstore_a",
      rule_set: inputs().rule_set,
      components: {
        supplier_shipping: { amount_minor: 300, class: "known" },
        packaging: { amount_minor: 0, class: "estimated" },
      },
      fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
    }
    expect(costProfileBody.safeParse(profile).success).toBe(true)
    expect(
      costProfileBody.safeParse({ ...profile, fee_schedule: null }).success
    ).toBe(true)
    for (const bad of [
      // IR-W2-16 F4: cap on the allowed change, no negative components.
      { rule_set: { ...profile.rule_set, max_change_bp: 5001 } },
      {
        components: {
          ...profile.components,
          packaging: { amount_minor: -1, class: "known" },
        },
      },
      { components: { packaging: { amount_minor: 0, class: "known" } } },
      {
        components: {
          ...profile.components,
          supplier_cost: { amount_minor: 1, class: "known" },
        },
      },
      {
        components: {
          supplier_shipping: { amount_minor: -1, class: "known" },
        },
      },
      {
        components: {
          supplier_shipping: { amount_minor: 1, class: "missing" },
        },
      },
      {
        rule_set: {
          ...profile.rule_set,
          min_contribution_margin_bp: 1999,
        },
      },
    ])
      expect(costProfileBody.safeParse({ ...profile, ...bad }).success).toBe(
        false
      )
  })

  it("experiment arms are distinct", () => {
    const e = {
      store_id: "acstore_a",
      variant_id: "variant_1",
      name: "Price test A",
      metric: "conversion_rate",
      arms: [
        { label: "control", price_minor: 2500 },
        { label: "higher", price_minor: 2700 },
      ],
      design: DESIGN,
    }
    expect(experimentBody.safeParse(e).success).toBe(true)
    expect(
      experimentBody.safeParse({ ...e, arms: [e.arms[0], e.arms[0]] }).success
    ).toBe(false)
  })
})
