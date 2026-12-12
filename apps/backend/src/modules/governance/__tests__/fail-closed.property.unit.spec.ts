import fc from "fast-check"
import {
  ACTIONS,
  FINANCIAL,
  OPEN,
  badActor,
  fakeGovernance as service,
  settle,
  thrown,
  unknownEnv,
  type Action,
} from "../../../lib/governance/__tests__/fail-closed-fixtures"
import type { AuthorizeRequest } from "../../../lib/ops/governance-port"

/**
 * B33 / AG-015-09: `GovernanceModuleService.authorize` fails closed.
 *
 * The real service runs on the scripted in-memory transaction of
 * `fakeGovernance` (fail-closed-fixtures.ts). For the four effects of the
 * brief:
 * - a missing or unknown actor is denied before any query;
 * - an unknown AC_ENVIRONMENT (options or process env) is denied and writes
 *   nothing;
 * - a financial effect without a budget account or limit is denied with
 *   `budget_missing` and reserves nothing;
 * - a dependency (any query) that throws at any point never yields `allow`:
 *   authorize rejects, nothing is committed, so the caller does not act.
 * Each property first checks that the same world allows the action, so a
 * deny comes from the one broken input.
 */

const RUNS = { numRuns: 200 }
const action = fc.constantFrom(...ACTIONS)

let seq = 0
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
    data_observed_at: new Date(Date.now() - 30_000).toISOString(),
    idempotency_key: `b33:${action}:${++seq}`,
    ...(FINANCIAL.has(action) ? { amount_minor: 1300, currency: "eur" } : {}),
    ...over,
  } as AuthorizeRequest
}

describe("governance service fails closed (B33)", () => {
  it.each(ACTIONS)(
    "the open world allows %s and commits its writes (not vacuous)",
    async (a) => {
      const { svc, state } = service(a, OPEN)
      const out = await svc.authorize(request(a))
      expect(out.decision).toBe("allow")
      expect(state.committed).toContain('insert into "authorization_decision"')
      if (FINANCIAL.has(a))
        expect(state.committed).toContain('insert into "budget_reservation"')
    }
  )

  it("a missing or unknown actor is denied before any query", async () => {
    await fc.assert(
      fc.asyncProperty(action, badActor, async (a, actor) => {
        const { svc, state } = service(a, OPEN)
        const out = await svc.authorize(request(a, { actor: actor as never }))
        expect(out).toMatchObject({
          decision: "deny",
          reasons: ["invalid_request"],
        })
        expect(state.calls).toBe(0)
        expect(state.committed).toEqual([])
      }),
      RUNS
    )
  })

  it("an unknown AC_ENVIRONMENT is denied and writes nothing", async () => {
    const saved = process.env.AC_ENVIRONMENT
    try {
      await fc.assert(
        fc.asyncProperty(
          action,
          unknownEnv,
          fc.constantFrom<"live" | "simulation">("live", "simulation"),
          fc.boolean(),
          async (a, value, effect_mode, viaProcessEnv) => {
            // Either the real read path (process.env) or the options override.
            process.env.AC_ENVIRONMENT = value
            const { svc, state } = service(
              a,
              OPEN,
              viaProcessEnv ? "from_process_env" : "misconfigured"
            )
            const out = await svc.authorize(request(a, { effect_mode }))
            expect(out).toMatchObject({
              decision: "deny",
              reasons: ["environment_misconfigured"],
            })
            expect(state.committed).toEqual([])
          }
        ),
        RUNS
      )
    } finally {
      if (saved === undefined) delete process.env.AC_ENVIRONMENT
      else process.env.AC_ENVIRONMENT = saved
    }
  })

  it("a financial effect without a budget account or limit reserves nothing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Action>("refund.execute", "supplier_order.submit"),
        fc.oneof(
          fc.constant({ accounts: 0, limits: true }),
          fc.integer({ min: 1, max: 3 }).map((n) => ({
            accounts: n,
            limits: false,
          }))
        ),
        fc.constantFrom<"live" | "simulation">("live", "simulation"),
        async (a, budget, effect_mode) => {
          const { svc, state } = service(
            a,
            { ...OPEN, ...budget },
            effect_mode === "live" ? "production" : "staging"
          )
          const out = await svc.authorize(request(a, { effect_mode }))
          expect(out).toMatchObject({
            decision: "deny",
            reasons: ["budget_missing"],
          })
          expect(state.committed).toEqual([])
        }
      ),
      RUNS
    )
  })

  it("a dependency that throws at any query never yields allow", async () => {
    // Count the queries of a successful allow per action.
    const queries = new Map<Action, number>()
    for (const a of ACTIONS) {
      const { svc, state } = service(a, OPEN)
      expect((await svc.authorize(request(a))).decision).toBe("allow")
      queries.set(a, state.calls)
    }
    await fc.assert(
      fc.asyncProperty(
        action.chain((a) =>
          fc.tuple(
            fc.constant(a),
            fc.integer({ min: 0, max: (queries.get(a) as number) - 1 })
          )
        ),
        thrown,
        async ([a, at], error) => {
          const { svc, state } = service(a, {
            ...OPEN,
            throwAt: at,
            error,
          })
          const r = await settle(svc.authorize(request(a)))
          expect(r.ok).toBe(false)
          if (!r.ok) expect(r.error).toBe(error)
          expect(state.rolledBack).toBe(1)
          expect(state.committed).toEqual([])
        }
      ),
      RUNS
    )
  })
})
