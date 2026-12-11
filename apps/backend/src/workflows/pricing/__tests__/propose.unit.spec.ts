import { previewProposal, proposePrice, proposeRollback } from "../propose"
import { container } from "./fakes"
import { PricingError } from "../../../modules/pricing/errors"
import { NOW, inputs } from "./fixtures"

const actor = { type: "admin" as const, id: "user_1" }
const S = "acstore_a"
const KEY = `${S}|variant_1|`

async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return e as {
      code: string
      status: number
      details: Record<string, unknown>
    }
  }
  throw new Error("did not throw")
}

const body = (over: Record<string, unknown> = {}) =>
  ({
    store_id: S,
    variant_id: "variant_1",
    region_id: null,
    mode: "admin",
    proposed_minor: 2700,
    reason_code: "supplier_cost_up",
    ...over,
  }) as any

function setup(price: number | null = 2500) {
  const t = container()
  if (price !== null) t.prices.prices.set(KEY, price)
  return t
}

describe("proposePrice", () => {
  it("admin: stores the proposal with the server's current price and a preview", async () => {
    const t = setup()
    const r = await proposePrice(t.c, body(), actor, NOW)
    expect(r.created).toBe(true)
    expect(r.proposal).toMatchObject({
      store_id: S,
      current_minor: 2500,
      proposed_minor: 2700,
      source: "admin",
      reason_code: "supplier_cost_up",
      market: "nl",
      currency: "eur",
      created_by: "user_1",
      preview: expect.objectContaining({
        old_minor: 2500,
        new_minor: 2700,
        label: "estimated",
      }),
    })
    expect(r.proposal.idempotency_key).toMatch(/^acstore_a:/)
    const again = await proposePrice(t.c, body(), actor, NOW)
    expect(again.created).toBe(false)
  })

  it("recommendation: the price recommendPrice gives", async () => {
    const t = setup(1500)
    const r = await proposePrice(
      t.c,
      body({
        mode: "recommendation",
        proposed_minor: undefined,
        reason_code: undefined,
        idempotency_key: "idem_key_1",
      }),
      actor,
      NOW
    )
    expect(r.proposal.source).toBe("recommendation")
    expect(r.proposal.reason_code).toBe("recommend_v1")
    expect(r.proposal.proposed_minor).toBeGreaterThan(1500)
    expect(r.proposal.preview.reason_codes).toContain("raise_to_min_margin")
    expect(r.proposal.idempotency_key).toBe("idem_key_1")
  })

  it("recommendation without a change: 409 no_price_proposed with reasons", async () => {
    const t = setup(2500)
    const e = await failure(
      proposePrice(
        t.c,
        body({
          mode: "recommendation",
          proposed_minor: undefined,
          reason_code: undefined,
        }),
        actor,
        NOW
      )
    )
    expect(e).toMatchObject({ code: "no_price_proposed", status: 409 })
    expect(e.details.reason_codes).toContain("current_price_compliant")
  })

  it("the cooldown uses the server's last change", async () => {
    const t = setup(1500)
    t.pricing.history.push({
      id: "phist_x",
      store_id: S,
      variant_id: "variant_1",
      applied_at: new Date(NOW.getTime() - 3600_000),
    })
    t.costs.inputs.rule_set = {
      ...t.costs.inputs.rule_set,
      min_hours_between_changes: 24,
    }
    const e = await failure(
      proposePrice(
        t.c,
        body({
          mode: "recommendation",
          proposed_minor: undefined,
          reason_code: undefined,
        }),
        actor,
        NOW
      )
    )
    expect(e.details.reason_codes).toContain("cooldown_active")
    const admin = await failure(
      proposePrice(t.c, body({ proposed_minor: 1800 }), actor, NOW)
    )
    expect(admin.code).toBe("cooldown_active")
  })

  it("refuses a price that breaks a rule, with the preview", async () => {
    const t = setup(1600)
    const e = await failure(
      proposePrice(t.c, body({ proposed_minor: 1500 }), actor, NOW)
    )
    expect(e).toMatchObject({ code: "margin_below_minimum", status: 409 })
    expect(e.details.preview).toMatchObject({ new_minor: 1500 })
  })

  it("takes the inputs from the server's cost source, never the body (SEC-W2-01)", async () => {
    const t = setup()
    const r = await proposePrice(
      t.c,
      body({ supplier_offer_id: "soffer_2" }),
      actor,
      NOW
    )
    expect(t.costs.calls).toEqual([
      { store_id: S, variant_id: "variant_1", offer: "soffer_2" },
    ])
    expect(r.proposal.inputs.rule_set).toEqual(t.costs.inputs.rule_set)
    expect(r.proposal.cost_observed_at).toEqual(NOW)
    expect(r.proposal.preview.rule_results).toContainEqual({
      rule: "margin_minimum",
      result: "pass",
    })
    // New cost data gives a new proposal, not the stored one.
    t.costs.observed_at = new Date(NOW.getTime() - 60_000)
    const again = await proposePrice(
      t.c,
      body({ supplier_offer_id: "soffer_2" }),
      actor,
      NOW
    )
    expect(again.created).toBe(true)
  })

  it("passes the cost source's refusals through", async () => {
    const t = setup()
    t.costs.fail = new PricingError("cost_profile_missing", 409, "none")
    expect(await failure(proposePrice(t.c, body(), actor, NOW))).toMatchObject({
      code: "cost_profile_missing",
      status: 409,
    })
  })

  it("rejects cost data from the future and cost data that is already stale", async () => {
    const t = setup()
    t.costs.observed_at = new Date(NOW.getTime() + 600_000)
    expect(await failure(proposePrice(t.c, body(), actor, NOW))).toMatchObject({
      code: "cost_observed_in_future",
      status: 409,
    })
    t.costs.observed_at = new Date(NOW.getTime() + 60_000)
    expect((await proposePrice(t.c, body(), actor, NOW)).created).toBe(true)
    t.costs.observed_at = new Date(NOW.getTime() - 2 * 86400_000)
    expect(
      await failure(proposePrice(t.c, body(), actor, NOW, {}))
    ).toMatchObject({ code: "cost_stale", status: 409 })
  })

  it("409 store_price_missing without a store price; 404 for an unknown store", async () => {
    const t = setup(null)
    expect(await failure(proposePrice(t.c, body(), actor, NOW))).toMatchObject({
      code: "store_price_missing",
    })
    expect(
      await failure(
        proposePrice(t.c, body({ store_id: "acstore_missing" }), actor, NOW)
      )
    ).toMatchObject({ status: 404 })
  })
})

describe("proposeRollback", () => {
  function applied() {
    const t = setup(2700)
    const origin = t.pricing.open(S, {
      status: "applied",
      inputs: inputs(),
      cost_observed_at: NOW,
    })
    t.pricing.history.push({
      id: "phist_1",
      store_id: S,
      variant_id: "variant_1",
      region_id: null,
      old_minor: 2500,
      new_minor: 2700,
      proposal_id: origin.id,
    })
    return t
  }

  it("creates a new proposal back to the old price; history is untouched; repeat returns it", async () => {
    const t = applied()
    const r = await proposeRollback(
      t.c,
      { store_id: S, history_id: "phist_1" },
      actor,
      NOW
    )
    expect(r.proposal).toMatchObject({
      source: "rollback",
      current_minor: 2700,
      proposed_minor: 2500,
      rollback_of_history_id: "phist_1",
    })
    expect(r.proposal.preview.reason_codes).toContain("rollback")
    expect(t.pricing.history).toHaveLength(1)
    expect(
      (
        await proposeRollback(
          t.c,
          { store_id: S, history_id: "phist_1" },
          actor,
          NOW
        )
      ).created
    ).toBe(false)
  })

  it("409 rollback_not_head for an entry that is not the newest change of its price", async () => {
    const t = applied()
    t.pricing.history.push({
      id: "phist_2",
      store_id: S,
      variant_id: "variant_1",
      region_id: null,
      old_minor: 2700,
      new_minor: 2800,
      proposal_id: "pprop_x",
    })
    expect(
      await failure(
        proposeRollback(t.c, { store_id: S, history_id: "phist_1" }, actor, NOW)
      )
    ).toMatchObject({
      code: "rollback_not_head",
      details: { head_history_id: "phist_2" },
    })
  })

  it("409 nothing_to_roll_back when the price already is the old one", async () => {
    const t = applied()
    t.prices.prices.set(KEY, 2500)
    expect(
      await failure(
        proposeRollback(t.c, { store_id: S, history_id: "phist_1" }, actor, NOW)
      )
    ).toMatchObject({ code: "nothing_to_roll_back" })
  })

  it("409 when the price is gone or the old price breaks the rules now", async () => {
    const t = applied()
    t.prices.prices.delete(KEY)
    expect(
      await failure(
        proposeRollback(t.c, { store_id: S, history_id: "phist_1" }, actor, NOW)
      )
    ).toMatchObject({ code: "store_price_missing" })
    const u = applied()
    u.pricing.history[0].old_minor = 1500
    expect(
      await failure(
        proposeRollback(u.c, { store_id: S, history_id: "phist_1" }, actor, NOW)
      )
    ).toMatchObject({ code: "margin_below_minimum" })
  })

  it("404 from another store", async () => {
    const t = applied()
    expect(
      await failure(
        proposeRollback(
          t.c,
          { store_id: "acstore_b", history_id: "phist_1" },
          actor,
          NOW
        )
      )
    ).toMatchObject({ status: 404 })
  })
})

describe("previewProposal", () => {
  it("shows the price now and whether an apply would conflict", async () => {
    const t = setup()
    const p = t.pricing.open(S)
    expect(await previewProposal(t.c, S, p.id)).toMatchObject({
      current_minor_now: 2500,
      would_conflict: false,
    })
    t.prices.prices.set(KEY, 2600)
    expect(await previewProposal(t.c, S, p.id)).toMatchObject({
      current_minor_now: 2600,
      would_conflict: true,
    })
  })

  it("gives the approver margins, rule results, cost age and the inputs hash", async () => {
    const t = setup()
    const { proposal } = await proposePrice(t.c, body(), actor, NOW)
    const later = new Date(NOW.getTime() + 3600_000)
    const v = await previewProposal(t.c, S, proposal.id, later, {})
    expect(v.approval_view).toMatchObject({
      old_minor: 2500,
      new_minor: 2700,
      currency: "eur",
      min_margin_bp: 2000,
      cost_observed_at: NOW.toISOString(),
      cost_age_s: 3600,
      cost_max_age_s: 86400,
      inputs_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      label: "estimated",
    })
    expect(v.approval_view.new_margin_bp).toBe(proposal.preview.new_margin_bp)
    expect(v.approval_view.rule_results).toHaveLength(5)
  })
})
