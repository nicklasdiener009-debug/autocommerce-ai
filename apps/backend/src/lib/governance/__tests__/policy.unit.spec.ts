import fc from "fast-check"
import type { AuthorizeRequest } from "../../ops/governance-port"
import { CATALOGUE_ACTIONS, lookupAction } from "../catalogue"
import {
  PAUSE_SCOPES,
  checkApproval,
  domainScope,
  effectiveSetting,
  evaluate,
  isPausedBy,
  pauseKeysFor,
  type ApprovalView,
  type AutonomySettingView,
  type EvaluationInput,
} from "../policy"

const NOW = new Date("2026-12-11T12:00:00.000Z")

const req = (over: Partial<AuthorizeRequest> = {}): AuthorizeRequest => ({
  actor: { type: "system", id: "job_x" },
  action: "price.propose",
  store_id: "store_a",
  market: "nl",
  resource: { type: "product", id: "p1" },
  effect_mode: "live",
  params: {},
  idempotency_key: "k1",
  ...over,
})

const setting = (
  over: Partial<AutonomySettingView> = {}
): AutonomySettingView => ({
  id: "gaut_1",
  action: "price.propose",
  agent_id: null,
  store_id: null,
  market: null,
  supplier_id: null,
  risk: null,
  level: 4,
  max_amount_minor: null,
  currency: null,
  decision_ref: null,
  set_at: new Date("2026-12-01T00:00:00Z"),
  ...over,
})

const input = (over: Partial<EvaluationInput> = {}): EvaluationInput => ({
  request: req(),
  now: NOW,
  environment: "development",
  pauses: [],
  settings: [],
  agent_actions: [],
  params_hash: "h1",
  approval: null,
  ...over,
})

const approval = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  id: "gapr_1",
  action: "supplier_order.cancel",
  effect_mode: "live",
  store_id: "store_a",
  params_hash: "h1",
  decision: "approved",
  expires_at: new Date(NOW.getTime() + 3600_000),
  consumed_at: null,
  consumed_by_key: null,
  ...over,
})

const liveCancel = (over: Partial<AuthorizeRequest> = {}) =>
  req({ action: "supplier_order.cancel", ...over })
const cancelSetting = (over: Partial<AutonomySettingView> = {}) =>
  setting({
    action: "supplier_order.cancel",
    level: 3,
    decision_ref: "D-050",
    ...over,
  })

describe("evaluate: order of checks", () => {
  it("allows an internal level 4 action", () => {
    expect(evaluate(input())).toMatchObject({
      decision: "allow",
      level: 4,
      approval: null,
      budget: null,
    })
  })

  it.each([
    [{ actor: { type: "robot", id: "x" } }],
    [{ actor: { type: "system", id: "" } }],
    [{ effect_mode: "maybe" }],
    [{ idempotency_key: "" }],
    [{ resource: { type: "x" } }],
    [{ amount_minor: 1.5, currency: "eur" }],
    [{ amount_minor: -1, currency: "eur" }],
    [{ amount_minor: 1, currency: "EUR" }],
    [{ risk: "extreme" }],
    // SEC-0915-04: an upper-case or malformed market would skip market rules.
    [{ market: "NL" }],
    [{ market: "nld" }],
    [{ market: 5 }],
  ])("denies a malformed request %j", (patch) => {
    expect(evaluate(input({ request: req(patch as never) }))).toMatchObject({
      decision: "deny",
      reasons: ["invalid_request"],
    })
  })

  it("denies a null request", () => {
    expect(evaluate(input({ request: null as never })).decision).toBe("deny")
  })

  it("1 denies an unknown action", () => {
    expect(
      evaluate(input({ request: req({ action: "money.print" }) }))
    ).toMatchObject({
      reasons: ["unknown_action"],
    })
  })

  it("2 denies when paused, before anything else", () => {
    expect(
      evaluate(input({ pauses: [{ scope: "global", target: null }] }))
    ).toMatchObject({ decision: "deny", reasons: ["paused"] })
  })

  it("3 denies an agent outside its catalogue entry, allows inside", () => {
    const agent = req({ actor: { type: "agent", id: "pricing_agent" } })
    expect(evaluate(input({ request: agent }))).toMatchObject({
      reasons: ["agent_action_not_allowed"],
    })
    expect(
      evaluate(input({ request: agent, agent_actions: ["price.propose"] }))
        .decision
    ).toBe("allow")
  })

  it("4 lets only admins through governance.*", () => {
    const g = (type: "admin" | "system" | "agent") =>
      evaluate(
        input({
          request: req({
            action: "governance.pause.set",
            actor: { type, id: "u1" },
          }),
          agent_actions: ["governance.pause.set"],
        })
      )
    expect(g("admin").decision).toBe("allow")
    expect(g("system")).toMatchObject({ reasons: ["admin_only"] })
    expect(g("agent")).toMatchObject({ reasons: ["admin_only"] })
  })

  describe("5 stale data", () => {
    const sim = (data_observed_at?: string) =>
      evaluate(
        input({
          request: req({
            action: "supplier_order.submit",
            effect_mode: "simulation",
            amount_minor: 100,
            currency: "eur",
            data_observed_at,
          }),
        })
      )
    it.each([
      [undefined],
      ["not a date"],
      [new Date(NOW.getTime() - 901_000).toISOString()],
      [new Date(NOW.getTime() + 61_000).toISOString()],
    ])("denies %p", (at) => {
      expect(sim(at)).toMatchObject({ reasons: ["stale_data"] })
    })
    it("allows fresh data", () => {
      expect(
        sim(new Date(NOW.getTime() - 899_000).toISOString())
      ).toMatchObject({
        decision: "allow",
        level: 4,
        budget: {
          category: "supplier_purchase",
          mode: "simulation",
          amount_minor: 100,
          currency: "eur",
        },
      })
    })
  })

  describe("6 environment", () => {
    it("denies live external without a decision_ref on the setting", () => {
      expect(evaluate(input({ request: liveCancel() }))).toMatchObject({
        reasons: ["live_not_enabled"],
      })
      expect(
        evaluate(
          input({
            request: liveCancel(),
            settings: [cancelSetting({ decision_ref: null })],
          })
        )
      ).toMatchObject({ reasons: ["live_not_enabled"] })
    })
    it("denies live external outside production even with a decision_ref", () => {
      for (const environment of ["development", "test", "staging"] as const) {
        expect(
          evaluate(
            input({
              request: liveCancel(),
              settings: [cancelSetting()],
              environment,
            })
          )
        ).toMatchObject({ reasons: ["live_not_enabled"] })
      }
    })
    it("passes live external in production with a decision_ref, then applies its level", () => {
      expect(
        evaluate(
          input({
            request: liveCancel(),
            settings: [cancelSetting()],
            environment: "production",
          })
        )
      ).toMatchObject({
        decision: "require_approval",
        reasons: ["approval_required"],
        level: 3,
      })
    })
    it("denies simulation in production, uses simulation_level elsewhere", () => {
      const r = req({
        action: "campaign.activate",
        effect_mode: "simulation",
        amount_minor: 5,
        currency: "eur",
      })
      expect(
        evaluate(input({ request: r, environment: "production" }))
      ).toMatchObject({
        reasons: ["simulation_in_production"],
      })
      expect(
        evaluate(input({ request: r, environment: "staging" }))
      ).toMatchObject({
        decision: "require_approval",
        level: 3,
      })
    })
    it("denies every effect mode when the environment is misconfigured", () => {
      for (const effect_mode of ["simulation", "live"] as const) {
        const r = req({
          action: "campaign.activate",
          effect_mode,
          amount_minor: 5,
          currency: "eur",
        })
        expect(
          evaluate(input({ request: r, environment: "misconfigured" }))
        ).toMatchObject({
          decision: "deny",
          reasons: ["environment_misconfigured"],
        })
      }
    })
    it("lets a setting override simulation_level", () => {
      const r = req({
        action: "campaign.activate",
        effect_mode: "simulation",
        amount_minor: 5,
        currency: "eur",
      })
      expect(
        evaluate(
          input({
            request: r,
            settings: [setting({ action: "campaign.activate", level: 0 })],
          })
        )
      ).toMatchObject({ reasons: ["disabled"] })
    })
    it("uses default_level for a simulated action without simulation_level", () => {
      const r = req({
        action: "customer_message.send",
        effect_mode: "simulation",
      })
      expect(evaluate(input({ request: r }))).toMatchObject({
        reasons: ["disabled"],
        level: 0,
      })
    })
    it("lets a live financial action reach the budget step in production only within a limit", () => {
      const r = req({
        action: "refund.execute",
        amount_minor: 10,
        currency: "eur",
      })
      expect(
        evaluate(
          input({
            request: r,
            environment: "production",
            settings: [
              setting({
                action: "refund.execute",
                level: 4,
                decision_ref: "D-051",
              }),
            ],
          })
        )
      ).toMatchObject({
        decision: "require_approval",
        reasons: ["no_autonomy_limit"],
      })
      expect(
        evaluate(
          input({
            request: r,
            environment: "production",
            settings: [
              setting({
                action: "refund.execute",
                level: 4,
                decision_ref: "D-051",
                max_amount_minor: 10,
                currency: "eur",
              }),
            ],
          })
        )
      ).toMatchObject({
        decision: "allow",
        budget: { category: "refund", mode: "real", amount_minor: 10 },
      })
    })
    it("does not gate live internal actions on a decision_ref", () => {
      expect(
        evaluate(input({ request: req({ action: "refund.request" }) })).decision
      ).toBe("allow")
    })
  })

  describe("6a amount", () => {
    it("denies financial actions without amount and currency", () => {
      const r = req({
        action: "supplier_order.submit",
        effect_mode: "simulation",
        data_observed_at: NOW.toISOString(),
      })
      expect(evaluate(input({ request: r }))).toMatchObject({
        reasons: ["amount_required"],
      })
      expect(
        evaluate(input({ request: { ...r, amount_minor: 1 } }))
      ).toMatchObject({ reasons: ["amount_required"] })
    })
    it("denies an amount without a currency on other actions", () => {
      expect(
        evaluate(input({ request: req({ amount_minor: 1 }) }))
      ).toMatchObject({ reasons: ["invalid_request"] })
    })
  })

  describe("7 levels", () => {
    it.each([
      [0, "disabled"],
      [1, "observe_only"],
      [2, "recommend_only"],
    ] as const)("level %i denies %s", (level, reason) => {
      expect(evaluate(input({ settings: [setting({ level })] }))).toMatchObject(
        {
          decision: "deny",
          reasons: [reason],
          level,
          setting_id: "gaut_1",
        }
      )
    })
    it("level 4 above the limit requires approval; within allows", () => {
      const s = setting({ max_amount_minor: 100, currency: "eur" })
      const r = (amount_minor?: number, currency?: string) =>
        evaluate(
          input({ settings: [s], request: req({ amount_minor, currency }) })
        )
      expect(r(100, "eur").decision).toBe("allow")
      expect(r(101, "eur")).toMatchObject({
        decision: "require_approval",
        reasons: ["above_autonomy_limit"],
      })
      expect(r(50, "usd")).toMatchObject({ decision: "require_approval" })
      expect(r()).toMatchObject({ decision: "require_approval" })
    })
    it("level 5 behaves like 4", () => {
      expect(
        evaluate(input({ settings: [setting({ level: 5 })] }))
      ).toMatchObject({ decision: "allow", level: 5 })
    })
    it("level 3 with a valid approval allows and asks to consume it", () => {
      expect(
        evaluate(
          input({
            request: liveCancel({ approval_id: "gapr_1" }),
            settings: [cancelSetting()],
            approval: approval(),
            environment: "production",
          })
        )
      ).toMatchObject({
        decision: "allow",
        reasons: ["approved"],
        approval: { id: "gapr_1", already_consumed_by_this_key: false },
        budget: null,
      })
    })
    it("level 3 with an unusable approval denies with its reason", () => {
      expect(
        evaluate(
          input({
            request: liveCancel({ approval_id: "gapr_1" }),
            settings: [cancelSetting()],
            environment: "production",
            approval: approval({ consumed_at: NOW, consumed_by_key: "other" }),
          })
        )
      ).toMatchObject({ decision: "deny", reasons: ["approval_consumed"] })
    })
  })
})

describe("checkApproval", () => {
  const r = {
    action: "supplier_order.cancel",
    store_id: "store_a",
    effect_mode: "live",
    idempotency_key: "k1",
  }
  it.each([
    [null, "approval_not_found"],
    [approval({ action: "price.apply" }), "approval_params_mismatch"],
    [approval({ store_id: "store_b" }), "approval_params_mismatch"],
    [approval({ store_id: null }), "approval_params_mismatch"],
    [approval({ effect_mode: "simulation" }), "approval_params_mismatch"],
    [approval({ params_hash: "h2" }), "approval_params_mismatch"],
    [
      approval({ consumed_at: NOW, consumed_by_key: "k2" }),
      "approval_consumed",
    ],
    [approval({ expires_at: NOW }), "approval_expired"],
    [approval({ decision: "expired" }), "approval_expired"],
    [approval({ decision: "pending" }), "approval_pending"],
    [approval({ decision: "rejected" }), "approval_rejected"],
    [
      approval({ decision: "revision_requested" }),
      "approval_revision_requested",
    ],
    [approval({ decision: "cancelled" }), "approval_cancelled"],
  ])("refuses %j", (a, reason) => {
    expect(checkApproval(a, r, "h1", NOW)).toEqual({ ok: false, reason })
  })
  it("accepts a valid one and recognises its own consumption", () => {
    expect(checkApproval(approval(), r, "h1", NOW)).toEqual({
      ok: true,
      already_consumed_by_this_key: false,
    })
    expect(
      checkApproval(
        approval({ consumed_at: NOW, consumed_by_key: "k1" }),
        r,
        "h1",
        NOW
      )
    ).toEqual({
      ok: true,
      already_consumed_by_this_key: true,
    })
  })
})

describe("effectiveSetting", () => {
  const r = req({
    actor: { type: "agent", id: "ag1" },
    supplier_id: "sup1",
    risk: "low",
  })
  it("picks the most specific match, then the latest, then the larger id", () => {
    const general = setting({ id: "a" })
    const store = setting({ id: "b", store_id: "store_a", level: 2 })
    const agent = setting({ id: "c", agent_id: "ag1", level: 1 })
    const other = setting({
      id: "d",
      store_id: "store_b",
      agent_id: "ag1",
      level: 0,
    })
    expect(effectiveSetting([general, store, agent, other], r)?.id).toBe("c")
    expect(effectiveSetting([general, store], r)?.id).toBe("b")
    const later = setting({ id: "e", set_at: new Date("2026-12-02T00:00:00Z") })
    expect(effectiveSetting([general, later], r)?.id).toBe("e")
    expect(
      effectiveSetting([setting({ id: "z" }), setting({ id: "y" })], r)?.id
    ).toBe("z")
    expect(
      effectiveSetting(
        [
          setting({ id: "m", market: "nl" }),
          setting({ id: "s", supplier_id: "sup1" }),
          setting({ id: "k", risk: "low" }),
        ],
        r
      )?.id
    ).toBe("s")
  })
  it("ignores other actions and an agent setting for non-agents", () => {
    expect(effectiveSetting([setting({ action: "price.apply" })], r)).toBeNull()
    expect(
      effectiveSetting(
        [setting({ agent_id: "system_job" })],
        req({ actor: { type: "system", id: "system_job" } })
      )
    ).toBeNull()
  })
})

describe("pauses", () => {
  it("maps actions to scopes", () => {
    expect(domainScope("supplier_order.submit")).toBe("supplier_orders")
    expect(domainScope("campaign.activate")).toBe("advertising")
    expect(domainScope("ai.invoke")).toBeNull()
    expect(domainScope("price.apply")).toBe("price_changes")
    expect(domainScope("publication.publish")).toBe("publication")
    expect(domainScope("customer_message.send")).toBe("customer_messages")
    expect(domainScope("refund.execute")).toBeNull()
    expect(
      pauseKeysFor({
        action: "supplier_order.submit",
        store_id: "s",
        agent_id: "a",
        supplier_id: "sup",
      })
    ).toEqual([
      { scope: "global", target: null },
      { scope: "store", target: "s" },
      { scope: "agent", target: "a" },
      { scope: "action_category", target: "restricted" },
      { scope: "supplier_orders", target: null },
      { scope: "supplier_orders", target: "sup" },
    ])
  })
  it("matches only its own targets, and treats unknown actions as paused", () => {
    const q = {
      action: "supplier_order.submit",
      store_id: "s1",
      supplier_id: "sup1",
    }
    expect(isPausedBy([{ scope: "store", target: "s2" }], q)).toBe(false)
    expect(isPausedBy([{ scope: "store", target: "s1" }], q)).toBe(true)
    expect(isPausedBy([{ scope: "supplier_orders", target: "sup2" }], q)).toBe(
      false
    )
    expect(isPausedBy([{ scope: "supplier_orders", target: "sup1" }], q)).toBe(
      true
    )
    expect(isPausedBy([{ scope: "price_changes", target: null }], q)).toBe(
      false
    )
    expect(isPausedBy([{ scope: "action_category", target: "read" }], q)).toBe(
      false
    )
    expect(isPausedBy([], { action: "nope" })).toBe(true)
  })
})

describe("evaluate: properties", () => {
  const actor = fc.record({
    type: fc.constantFrom(
      "admin" as const,
      "system" as const,
      "agent" as const
    ),
    id: fc.constantFrom("u1", "ag1", "job1"),
  })
  const action = fc.oneof(
    fc.constantFrom(...CATALOGUE_ACTIONS),
    fc.constantFrom("governance.x", "nope.x")
  )
  const amount = fc.option(fc.integer({ min: 0, max: 1_000_000 }), {
    nil: undefined,
  })
  const request = fc.record({
    actor,
    action,
    store_id: fc.constantFrom("store_a", "store_b", null),
    market: fc.constantFrom("nl", "de", null),
    supplier_id: fc.constantFrom("sup1", null),
    resource: fc.constant({ type: "x", id: "1" }),
    effect_mode: fc.constantFrom("live" as const, "simulation" as const),
    amount_minor: amount,
    currency: fc.constantFrom("eur", "usd", undefined),
    params: fc.constant({}),
    risk: fc.constantFrom("low" as const, "high" as const, undefined),
    data_observed_at: fc.constant(NOW.toISOString()),
    approval_id: fc.constantFrom("gapr_1", undefined),
    idempotency_key: fc.constant("k1"),
  })
  const settingArb = fc.record({
    id: fc.constantFrom("s1", "s2", "s3"),
    action,
    agent_id: fc.constantFrom("ag1", null),
    store_id: fc.constantFrom("store_a", null),
    market: fc.constantFrom("nl", null),
    supplier_id: fc.constantFrom("sup1", null),
    risk: fc.constantFrom("low" as const, null),
    level: fc.constantFrom(0, 1, 2, 3, 4, 5) as fc.Arbitrary<
      0 | 1 | 2 | 3 | 4 | 5
    >,
    max_amount_minor: fc.option(fc.integer({ min: 0, max: 1_000_000 }), {
      nil: null,
    }),
    currency: fc.constantFrom("eur", "usd", null),
    decision_ref: fc.constantFrom("D-050", null),
    set_at: fc.constant(new Date("2026-12-01T00:00:00Z")),
  })
  const pause = fc.record({
    scope: fc.constantFrom(...PAUSE_SCOPES),
    target: fc.constantFrom(
      null,
      "store_a",
      "ag1",
      "sup1",
      "restricted",
      "controlled",
      "read"
    ),
  })
  const approvalArb = fc.option(
    fc.record({
      id: fc.constant("gapr_1"),
      action,
      effect_mode: fc.constantFrom("live" as const, "simulation" as const),
      store_id: fc.constantFrom("store_a", null),
      params_hash: fc.constantFrom("h1", "h2"),
      decision: fc.constantFrom("approved" as const, "pending" as const),
      expires_at: fc.constant(new Date(NOW.getTime() + 1000)),
      consumed_at: fc.constant(null),
      consumed_by_key: fc.constant(null),
    }),
    { nil: null }
  )
  const all = fc.record({
    request,
    settings: fc.array(settingArb, { maxLength: 4 }),
    pauses: fc.array(pause, { maxLength: 3 }),
    approval: approvalArb,
    agent_actions: fc.subarray([...CATALOGUE_ACTIONS, "governance.x"]),
    environment: fc.constantFrom("development" as const, "production" as const),
  })
  const run = (
    v: fc.Arbitrary<any> extends fc.Arbitrary<infer T> ? T : never
  ) => evaluate(input({ ...(v as object), params_hash: "h1" }))

  it("an unknown action always denies", () => {
    fc.assert(
      fc.property(all, (v) => {
        const out = run({ ...v, request: { ...v.request, action: "nope.x" } })
        expect(out).toMatchObject({ decision: "deny" })
      })
    )
  })

  it("an active matching pause always denies", () => {
    fc.assert(
      fc.property(all, fc.integer({ min: 0, max: 5 }), (v, pick) => {
        const r = v.request
        const keys = pauseKeysFor({
          action: r.action,
          store_id: r.store_id,
          agent_id: r.actor.type === "agent" ? r.actor.id : null,
          supplier_id: r.supplier_id,
        })
        const key = keys[pick % keys.length]
        const out = run({ ...v, pauses: [...v.pauses, key] })
        expect(out.decision).toBe("deny")
      })
    )
  })

  it("levels 0-2 never allow", () => {
    fc.assert(
      fc.property(all, (v) => {
        const out = run(v)
        if (out.level !== null && out.level <= 2)
          expect(out.decision).toBe("deny")
      })
    )
  })

  it("an agent never passes governance.*", () => {
    fc.assert(
      fc.property(all, (v) => {
        const out = run({
          ...v,
          request: {
            ...v.request,
            action: "governance.x",
            actor: { type: "agent", id: "ag1" },
          },
          agent_actions: ["governance.x"],
        })
        expect(out.decision).toBe("deny")
      })
    )
  })

  it("allow at level 4 or 5 without approval never exceeds the setting's limit", () => {
    fc.assert(
      fc.property(all, (v) => {
        const out = run(v)
        if (out.decision !== "allow" || out.approval) return
        const s = effectiveSetting(v.settings, v.request)
        const e = lookupAction(v.request.action)!
        if (e.effect === "financial" && v.request.effect_mode === "live") {
          expect(s?.max_amount_minor ?? null).not.toBeNull()
        }
        if (s && s.max_amount_minor !== null) {
          expect(v.request.amount_minor).toBeDefined()
          expect(v.request.amount_minor!).toBeLessThanOrEqual(
            s.max_amount_minor
          )
          expect(v.request.currency).toBe(s.currency)
        }
      })
    )
  })

  it("never allows live outside effects without a decision_ref, nor simulation in production", () => {
    fc.assert(
      fc.property(all, (v) => {
        const out = run(v)
        if (out.decision !== "allow") return
        const entry = lookupAction(v.request.action)!
        if (v.request.effect_mode === "simulation")
          expect(v.environment).not.toBe("production")
        if (
          v.request.effect_mode === "live" &&
          (entry.effect === "external" || entry.effect === "financial")
        ) {
          expect(v.environment).toBe("production")
          expect(
            effectiveSetting(v.settings, v.request)?.decision_ref
          ).toBeTruthy()
        }
        if (entry.effect === "financial") {
          expect(out.budget).not.toBeNull()
          expect(out.budget!.mode).toBe(
            v.request.effect_mode === "simulation" ? "simulation" : "real"
          )
        }
      })
    )
  })
})

describe("B185-03 effect_mode: refund simulation (Stripe TEST) vs live", () => {
  // The refund flow labels refund.execute "simulation" because Stripe runs in
  // TEST mode only (D-020); return.authorise is internal and always "live".
  const refund = (effect_mode: "live" | "simulation", approval_id?: string) =>
    req({
      action: "refund.execute",
      resource: { type: "refund_request", id: "rr_1" },
      effect_mode,
      amount_minor: 1_000,
      currency: "eur",
      approval_id,
    })
  const level3 = setting({
    action: "refund.execute",
    level: 3,
    decision_ref: "D-051",
  })
  const approved = (effect_mode: "live" | "simulation") =>
    approval({
      id: "gapr_r",
      action: "refund.execute",
      effect_mode,
    })

  it("staging simulation and production live take the same approval chain; only the budget mode differs", () => {
    const sim = { mode: "simulation" as const, env: "staging" as const }
    const live = { mode: "live" as const, env: "production" as const }
    const out = [sim, live].map(({ mode, env }) => {
      const ask = evaluate(
        input({ request: refund(mode), environment: env, settings: [level3] })
      )
      const ok = evaluate(
        input({
          request: refund(mode, "gapr_r"),
          environment: env,
          settings: [level3],
          approval: approved(mode),
        })
      )
      return { ask, ok }
    })
    for (const { ask, ok } of out) {
      expect(ask).toMatchObject({
        decision: "require_approval",
        reasons: ["approval_required"],
        level: 3,
      })
      expect(ok).toMatchObject({
        decision: "allow",
        reasons: ["approved"],
        level: 3,
        budget: { category: "refund", amount_minor: 1_000, currency: "eur" },
      })
    }
    expect(out[0].ok).toMatchObject({ budget: { mode: "simulation" } })
    expect(out[1].ok).toMatchObject({ budget: { mode: "real" } })
  })

  it("an approval never crosses modes, live is refused outside production, simulation inside it", () => {
    expect(
      evaluate(
        input({
          request: refund("live", "gapr_r"),
          environment: "production",
          settings: [level3],
          approval: approved("simulation"),
        })
      )
    ).toMatchObject({ decision: "deny", reasons: ["approval_params_mismatch"] })
    expect(
      evaluate(
        input({
          request: refund("live"),
          environment: "staging",
          settings: [level3],
        })
      )
    ).toMatchObject({ decision: "deny", reasons: ["live_not_enabled"] })
    expect(
      evaluate(
        input({
          request: refund("simulation"),
          environment: "production",
          settings: [level3],
        })
      )
    ).toMatchObject({ decision: "deny", reasons: ["simulation_in_production"] })
  })

  it("return.authorise is internal: live in staging needs no decision_ref", () => {
    expect(
      evaluate(
        input({
          request: req({
            action: "return.authorise",
            resource: { type: "return_request", id: "ret_1" },
          }),
          environment: "staging",
        })
      )
    ).toMatchObject({ decision: "require_approval", level: 3 })
  })
})
