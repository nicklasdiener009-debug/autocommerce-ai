import fc from "fast-check"
import {
  acEnvironment,
  type AcEnvironment,
  type AuthorizeRequest,
} from "../../ops/governance-port"
import { evaluate, type EvaluationInput } from "../policy"
import {
  ACTIONS,
  ENV_NAMES,
  FINANCIAL,
  badActorShape,
  unknownEnv,
  type Action,
} from "./fail-closed-fixtures"

/**
 * B33 / AG-015-09: governance fails closed (pure policy, 6.2).
 *
 * For the four governed effects named in the brief, any request with a
 * missing or unknown actor, any unknown AC_ENVIRONMENT, and any financial
 * request without an amount never gets `allow` from `evaluate`. Every
 * property starts from a world that DOES allow the action (checked first),
 * so a deny comes from the one broken input and the properties are not
 * vacuous. The service (budget, thrown dependencies) and the effect call
 * sites are covered in the module and workflow property specs.
 */

const NOW = new Date("2026-12-12T05:00:00.000Z")
const RUNS = { numRuns: 300 }
const action = fc.constantFrom(...ACTIONS)

/** A live request that the permissive world below allows. */
function request(action: Action, over: Partial<AuthorizeRequest> = {}) {
  return {
    actor: { type: "admin", id: "user_admin" },
    action,
    store_id: "store_a",
    market: "nl",
    supplier_id: "sup_1",
    resource: { type: "thing", id: "thing_1" },
    effect_mode: "live",
    params: { x: 1 },
    risk: "high",
    data_observed_at: new Date(NOW.getTime() - 30_000).toISOString(),
    idempotency_key: `k:${action}:1`,
    ...(FINANCIAL.has(action) ? { amount_minor: 1300, currency: "eur" } : {}),
    ...over,
  } as AuthorizeRequest
}

/** Production, an owner decision on file, full autonomy with a wide limit. */
function world(
  action: Action,
  over: Partial<EvaluationInput> = {}
): EvaluationInput {
  return {
    request: request(action),
    now: NOW,
    environment: "production",
    pauses: [],
    settings: [
      {
        id: "gaut_open",
        action,
        agent_id: null,
        store_id: null,
        market: null,
        supplier_id: null,
        risk: null,
        level: 5,
        // A limit only for money actions: on the others it would ask for one.
        max_amount_minor: FINANCIAL.has(action) ? 1_000_000_000 : null,
        currency: FINANCIAL.has(action) ? "eur" : null,
        decision_ref: "D-B33",
        set_at: new Date("2026-12-01T00:00:00Z"),
      },
    ],
    agent_actions: [...ACTIONS],
    params_hash: "h1",
    approval: null,
    ...over,
  }
}

describe("governance policy fails closed (B33)", () => {
  it.each(ACTIONS)(
    "the permissive baseline allows %s (properties are not vacuous)",
    (a) => {
      expect(evaluate(world(a)).decision).toBe("allow")
      expect(
        evaluate(
          world(a, {
            request: request(a, { effect_mode: "simulation" }),
            environment: "staging",
          })
        ).decision
      ).toBe("allow")
    }
  )

  it("a missing or unknown actor is never allowed", () => {
    fc.assert(
      fc.property(
        action,
        badActorShape,
        fc.constantFrom<AcEnvironment>(...(ENV_NAMES as AcEnvironment[])),
        fc.constantFrom<"live" | "simulation">("live", "simulation"),
        (a, actor, environment, effect_mode) => {
          const ev = evaluate(
            world(a, {
              environment,
              request: request(a, { actor: actor as never, effect_mode }),
            })
          )
          expect(ev.decision).toBe("deny")
          expect(ev.reasons).toEqual(["invalid_request"])
        }
      ),
      RUNS
    )
  })

  it("an agent actor outside its catalogue entry is never allowed", () => {
    fc.assert(
      fc.property(
        action,
        fc.stringMatching(/^[a-z][a-z0-9_]{2,20}$/),
        fc.subarray([...ACTIONS]),
        (a, id, granted) => {
          fc.pre(!granted.includes(a))
          const ev = evaluate(
            world(a, {
              agent_actions: granted,
              request: request(a, { actor: { type: "agent", id } }),
            })
          )
          expect(ev.decision).toBe("deny")
          expect(ev.reasons).toEqual(["agent_action_not_allowed"])
        }
      ),
      RUNS
    )
  })

  it("an unknown AC_ENVIRONMENT reads as misconfigured, whatever NODE_ENV says", () => {
    fc.assert(
      fc.property(
        unknownEnv,
        fc.option(fc.constantFrom("production", "development", "test", "x")),
        (value, node) => {
          expect(
            acEnvironment({
              AC_ENVIRONMENT: value,
              NODE_ENV: node ?? undefined,
            })
          ).toBe("misconfigured")
        }
      ),
      RUNS
    )
    // A production host that forgot the variable is misconfigured as well.
    for (const AC_ENVIRONMENT of [undefined, ""])
      expect(acEnvironment({ AC_ENVIRONMENT, NODE_ENV: "production" })).toBe(
        "misconfigured"
      )
  })

  it("a misconfigured environment never allows any of the four effects", () => {
    fc.assert(
      fc.property(
        action,
        unknownEnv,
        fc.constantFrom<"live" | "simulation">("live", "simulation"),
        fc.constantFrom(0, 1, 2, 3, 4, 5),
        (a, value, effect_mode, level) => {
          const environment = acEnvironment({ AC_ENVIRONMENT: value })
          const base = world(a)
          const ev = evaluate({
            ...base,
            environment,
            settings: base.settings.map((s) => ({
              ...s,
              level: level as 0 | 1 | 2 | 3 | 4 | 5,
            })),
            request: request(a, { effect_mode }),
          })
          expect(ev.decision).toBe("deny")
          expect(ev.reasons).toEqual(["environment_misconfigured"])
        }
      ),
      RUNS
    )
  })

  it("a financial effect without amount and currency is never allowed", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<Action>("refund.execute", "supplier_order.submit"),
        fc.constantFrom("amount", "currency", "both"),
        fc.constantFrom<"live" | "simulation">("live", "simulation"),
        (a, drop, effect_mode) => {
          const r = request(a, { effect_mode }) as Record<string, unknown>
          if (drop !== "currency") delete r.amount_minor
          if (drop !== "amount") delete r.currency
          const ev = evaluate(
            world(a, {
              request: r as AuthorizeRequest,
              environment: effect_mode === "live" ? "production" : "staging",
            })
          )
          expect(ev.decision).toBe("deny")
          expect(ev.reasons).toEqual(["amount_required"])
        }
      ),
      RUNS
    )
  })
})
