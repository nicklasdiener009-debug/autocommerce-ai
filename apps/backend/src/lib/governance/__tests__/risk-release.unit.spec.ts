import type { AuthorizeRequest } from "../../ops/governance-port"
import { paramsHash } from "../canonical"
import { lookupAction } from "../catalogue"
import {
  evaluate,
  type ApprovalView,
  type AutonomySettingView,
  type EvaluationInput,
} from "../policy"
import { autonomyInput, parseInput } from "../../../modules/governance/rules"

// IR-W2-140 H1/M2: order.risk_release against the REAL catalogue and policy
// (the HTTP spec only uses the fake governance port).
const NOW = new Date("2026-12-13T00:30:00.000Z")
const params = {
  assessment_id: "rska_1",
  rule_version: "risk-v2",
  reasons: ["new_customer_high_value"],
}
const req = (over: Partial<AuthorizeRequest> = {}): AuthorizeRequest => ({
  actor: { type: "system", id: "risk_screening" },
  action: "order.risk_release",
  store_id: "store_a",
  market: "de",
  resource: { type: "order", id: "order_1" },
  effect_mode: "live",
  amount_minor: 90_000,
  currency: "eur",
  params,
  risk: "high",
  data_observed_at: NOW.toISOString(),
  idempotency_key: "risk_release:order_1:request:1",
  ...over,
})
const hashOf = (r: AuthorizeRequest) =>
  paramsHash({
    action: r.action,
    store_id: r.store_id ?? null,
    resource: r.resource,
    amount_minor: r.amount_minor ?? null,
    currency: r.currency ?? null,
    params: r.params,
  })
const approval = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  id: "gapr_1",
  action: "order.risk_release",
  effect_mode: "live",
  store_id: "store_a",
  params_hash: hashOf(req()),
  decision: "approved",
  expires_at: new Date(NOW.getTime() + 3600_000),
  consumed_at: null,
  consumed_by_key: null,
  ...over,
})
const setting = (
  over: Partial<AutonomySettingView> = {}
): AutonomySettingView => ({
  id: "gaut_1",
  action: "order.risk_release",
  agent_id: null,
  store_id: null,
  market: null,
  supplier_id: null,
  risk: null,
  level: 5,
  max_amount_minor: null,
  currency: null,
  decision_ref: null,
  set_at: new Date("2026-12-01T00:00:00Z"),
  ...over,
})
const run = (r: AuthorizeRequest, over: Partial<EvaluationInput> = {}) =>
  evaluate({
    request: r,
    now: NOW,
    environment: "production",
    pauses: [],
    settings: [],
    agent_actions: [],
    params_hash: hashOf(r),
    approval: null,
    ...over,
  })

describe("order.risk_release with the real governance policy", () => {
  it("is catalogued as an owner-approval action (level 3, approval-gated), not disabled", () => {
    expect(lookupAction("order.risk_release")).toMatchObject({
      category: "restricted",
      default_level: 3,
      approval_gated: true,
    })
  })

  it.each(["development", "production"] as const)(
    "%s: the screening's request (system, no approval) needs an approval",
    (environment) => {
      expect(run(req(), { environment })).toMatchObject({
        decision: "require_approval",
        reasons: ["approval_required"],
        level: 3,
      })
    }
  )

  it("the admin release with the approved, matching approval is allowed (actor not bound)", () => {
    const r = req({
      actor: { type: "admin", id: "user_1" },
      approval_id: "gapr_1",
      idempotency_key: "risk_release:order_1:gapr_1",
    })
    expect(run(r, { approval: approval() })).toMatchObject({
      decision: "allow",
      reasons: ["approved"],
    })
  })

  it("an approval for another assessment, order or total cannot release this one", () => {
    const base = {
      actor: { type: "admin" as const, id: "user_1" },
      approval_id: "gapr_1",
      idempotency_key: "risk_release:order_1:gapr_1",
    }
    for (const r of [
      req({ ...base, params: { ...params, assessment_id: "rska_2" } }),
      req({ ...base, resource: { type: "order", id: "order_2" } }),
      req({ ...base, amount_minor: 90_001 }),
    ]) {
      expect(run(r, { approval: approval() })).toMatchObject({
        decision: "deny",
        reasons: ["approval_params_mismatch"],
      })
    }
  })

  it("a pending, rejected or consumed approval does not release", () => {
    const r = req({
      actor: { type: "admin", id: "user_1" },
      approval_id: "gapr_1",
      idempotency_key: "risk_release:order_1:gapr_1",
    })
    expect(
      run(r, { approval: approval({ decision: "pending" }) }).decision
    ).toBe("deny")
    expect(
      run(r, { approval: approval({ decision: "rejected" }) }).decision
    ).toBe("deny")
    expect(
      run(r, {
        approval: approval({ consumed_at: NOW, consumed_by_key: "other" }),
      })
    ).toMatchObject({ decision: "deny", reasons: ["approval_consumed"] })
  })

  it("M2: a level above 3 without an owner decision_ref is capped to approval", () => {
    expect(run(req(), { settings: [setting()] })).toMatchObject({
      decision: "require_approval",
      level: 3,
    })
    expect(
      run(req(), { settings: [setting({ decision_ref: "D-099" })] })
    ).toMatchObject({ decision: "allow", reasons: ["autonomy"] })
  })

  it("M2: an autonomy setting above 3 needs a decision_ref; level 3 does not", () => {
    expect(() =>
      parseInput(autonomyInput, { action: "order.risk_release", level: 4 })
    ).toThrow("decision_ref")
    expect(
      parseInput(autonomyInput, {
        action: "order.risk_release",
        level: 4,
        decision_ref: "D-099",
      }).level
    ).toBe(4)
    expect(
      parseInput(autonomyInput, { action: "order.risk_release", level: 3 })
        .level
    ).toBe(3)
  })
})
