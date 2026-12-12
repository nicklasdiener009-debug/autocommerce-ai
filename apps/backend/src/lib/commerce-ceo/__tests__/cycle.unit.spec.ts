import fc from "fast-check"
import {
  SYSTEM_PAUSE_ACTION,
  countAgentRuns,
  cycleLimits,
  pauseScopeFor,
  planCycle,
  runCycleSteps,
  stepName,
  type CycleDeps,
  type CycleStep,
} from "../cycle"
import { CYCLE_LIMITS } from "../types"
import { STORE } from "./fixtures"

function deps(over: Partial<CycleDeps> = {}, tick = 0) {
  let t = 1_000
  const executed: string[] = []
  const d: CycleDeps & { executed: string[] } = {
    now: () => (t += tick),
    isPaused: async () => false,
    runsToday: () => 0,
    execute: async (s) => {
      executed.push(stepName(s))
      return { code: "ok", counts: { n: 1 } }
    },
    ...over,
    executed,
  }
  return d
}

describe("bounded operating cycle (6.8)", () => {
  it("plans every enabled agent, then approvals sync and outcome evaluation", () => {
    expect(planCycle().map(stepName)).toEqual([
      "agent:fulfilment_monitor",
      "agent:finance_monitor",
      "agent:support_triage",
      "agent:ceo_planner",
      "sync_approvals",
      "evaluate_outcomes",
    ])
  })

  it("completes a plan within its limits and logs each step", async () => {
    const d = deps()
    const r = await runCycleSteps(planCycle(), cycleLimits({}), STORE, 1_000, d)
    expect(r).toMatchObject({
      status: "completed",
      stop_reason: null,
      steps_done: 6,
    })
    expect(
      r.log.every(
        (l) => l.status === "done" && l.code === "ok" && l.counts?.n === 1
      )
    ).toBe(true)
  })

  it("stops at max_steps before running the next step", async () => {
    const d = deps()
    const r = await runCycleSteps(
      planCycle(),
      { max_steps: 2, max_runtime_ms: 60_000 },
      STORE,
      1_000,
      d
    )
    expect(r).toMatchObject({
      status: "limit_reached",
      stop_reason: "max_steps",
      steps_done: 2,
    })
    expect(d.executed).toHaveLength(2)
    expect(r.log[r.log.length - 1]).toMatchObject({
      status: "stopped",
      code: "max_steps",
      step: "agent:support_triage",
    })
  })

  it("stops at max_runtime before running the next step", async () => {
    const d = deps({}, 400)
    const r = await runCycleSteps(
      planCycle(),
      { max_steps: 50, max_runtime_ms: 1_000 },
      STORE,
      1_000,
      d
    )
    expect(r.status).toBe("limit_reached")
    expect(r.stop_reason).toBe("max_runtime")
    expect(d.executed.length).toBeLessThan(6)
  })

  it("stops under a governance pause and runs nothing more", async () => {
    let calls = 0
    const d = deps({ isPaused: async () => ++calls > 1 })
    const r = await runCycleSteps(planCycle(), cycleLimits({}), STORE, 1_000, d)
    expect(r).toMatchObject({
      status: "paused",
      stop_reason: "paused",
      steps_done: 1,
    })
    expect(d.executed).toEqual(["agent:fulfilment_monitor"])
  })

  it("asks governance with the agent's own action and id, and a read probe for system steps", async () => {
    const scopes: unknown[] = []
    await runCycleSteps(
      planCycle(),
      cycleLimits({}),
      STORE,
      1_000,
      deps({ isPaused: async (s) => (scopes.push(s), false) })
    )
    expect(scopes[0]).toEqual({
      action: "supplier_order.cancel",
      store_id: STORE,
      agent_id: "fulfilment_monitor",
    })
    expect(scopes[scopes.length - 1]).toEqual({
      action: SYSTEM_PAUSE_ACTION,
      store_id: STORE,
      agent_id: null,
    })
    expect(
      pauseScopeFor({ kind: "agent", agent_id: "ghost" }, STORE).action
    ).toBe("unknown.agent")
  })

  it("skips agents over their daily run limit or not enabled", async () => {
    const plan: CycleStep[] = [
      { kind: "agent", agent_id: "finance_monitor" },
      { kind: "agent", agent_id: "pricing_analyst" },
      { kind: "agent", agent_id: "ghost" },
      { kind: "evaluate_outcomes" },
    ]
    const d = deps({ runsToday: (id) => (id === "finance_monitor" ? 48 : 0) })
    const r = await runCycleSteps(plan, cycleLimits({}), STORE, 1_000, d)
    expect(r.log.map((l) => [l.step, l.code])).toEqual([
      ["agent:finance_monitor", "daily_run_limit"],
      ["agent:pricing_analyst", "agent_not_enabled"],
      ["agent:ghost", "agent_not_enabled"],
      ["evaluate_outcomes", "ok"],
    ])
    expect(r.steps_done).toBe(1)
  })

  it("lets a step error propagate for the caller to dead-letter", async () => {
    const d = deps({ execute: async () => Promise.reject(new Error("boom")) })
    await expect(
      runCycleSteps(planCycle(), cycleLimits({}), STORE, 1_000, d)
    ).rejects.toThrow("boom")
  })

  it("never executes more steps than max_steps (property)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 8 }), async (max_steps) => {
        const d = deps()
        const r = await runCycleSteps(
          planCycle(),
          { max_steps, max_runtime_ms: 60_000 },
          STORE,
          1_000,
          d
        )
        expect(d.executed.length).toBe(Math.min(max_steps, 6))
        expect(r.steps_done).toBe(d.executed.length)
      })
    )
  })

  it("clamps limits to the allowed range", () => {
    expect(cycleLimits({})).toEqual({
      max_steps: CYCLE_LIMITS.default_max_steps,
      max_runtime_ms: CYCLE_LIMITS.default_max_runtime_ms,
    })
    expect(cycleLimits({ max_steps: 999, max_runtime_ms: 10_000_000 })).toEqual(
      {
        max_steps: CYCLE_LIMITS.max_max_steps,
        max_runtime_ms: CYCLE_LIMITS.max_max_runtime_ms,
      }
    )
    expect(cycleLimits({ max_steps: 0, max_runtime_ms: 10 })).toEqual(
      cycleLimits({})
    )
    expect(cycleLimits({ max_steps: 1.5 })).toEqual(cycleLimits({}))
  })

  it("counts agent runs from earlier step logs", () => {
    const at = "2026-12-11T00:00:00.000Z"
    const runs = countAgentRuns([
      [
        { step: "agent:a_one", status: "done", code: "ok", at },
        { step: "agent:a_one", status: "skipped", code: "x", at },
        { step: "sync_approvals", status: "done", code: "ok", at },
      ],
      [{ step: "agent:a_one", status: "done", code: "ok", at }],
    ])
    expect(Object.fromEntries(runs)).toEqual({ a_one: 2 })
  })
})
