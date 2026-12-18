/** B134-05 (b): CEO cycle with a frozen, jumping or backward clock. */
import { planCycle, runCycleSteps, stepName, type CycleDeps } from "../cycle"
import { STORE } from "./fixtures"

const LIMITS = { max_steps: 100, max_runtime_ms: 60_000 }
const START = 1_800_000_000_000

function deps(clock: () => number): CycleDeps {
  return {
    now: clock,
    isPaused: async () => false,
    runsToday: () => 0,
    execute: async () => ({ code: "ok", counts: {} }),
  }
}

describe("cycle under clock skew", () => {
  it("a frozen clock never trips the runtime limit; the plan completes", async () => {
    const r = await runCycleSteps(
      planCycle(),
      LIMITS,
      STORE,
      START,
      deps(() => START)
    )
    expect(r.status).toBe("completed")
    expect(r.steps_done).toBe(planCycle().length)
  })

  it("a forward jump past the limit stops before the next step, never mid-step", async () => {
    let t = START
    let calls = 0
    const d = deps(() => t)
    d.execute = async () => {
      calls += 1
      t += 61_000 // the first step takes longer than the limit
      return { code: "ok", counts: {} }
    }
    const r = await runCycleSteps(planCycle(), LIMITS, STORE, START, d)
    expect(calls).toBe(1)
    expect(r).toMatchObject({
      status: "limit_reached",
      stop_reason: "max_runtime",
    })
    expect(r.log[r.log.length - 1]?.step).toBe(stepName(planCycle()[1]))
  })

  it("exactly at the limit stops; one millisecond before runs", async () => {
    const atLimit = await runCycleSteps(
      planCycle(),
      LIMITS,
      STORE,
      START,
      deps(() => START + LIMITS.max_runtime_ms)
    )
    expect(atLimit.stop_reason).toBe("max_runtime")
    const before = await runCycleSteps(
      planCycle(),
      LIMITS,
      STORE,
      START,
      deps(() => START + LIMITS.max_runtime_ms - 1)
    )
    expect(before.status).toBe("completed")
  })

  it("a clock set back is bounded by max_steps instead of running forever", async () => {
    const r = await runCycleSteps(
      planCycle(),
      { ...LIMITS, max_steps: 2 },
      STORE,
      START,
      deps(() => START - 3_600_000)
    )
    expect(r).toMatchObject({
      status: "limit_reached",
      stop_reason: "max_steps",
      steps_done: 2,
    })
  })

  it("log timestamps follow the injected clock as ISO strings", async () => {
    const r = await runCycleSteps(
      planCycle(),
      LIMITS,
      STORE,
      START,
      deps(() => START)
    )
    expect(r.log.every((l) => l.at === new Date(START).toISOString())).toBe(
      true
    )
  })
})
