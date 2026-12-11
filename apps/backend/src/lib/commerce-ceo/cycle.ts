import { enabledAgents, lookupAgent } from "../governance/agents"
import type { PauseScope } from "../ops/governance-port"
import { CYCLE_LIMITS } from "./types"

/**
 * Bounded operating cycle (6.8, brief deliverable 4). Pure orchestration:
 * the caller injects the clock, the pause check and the step executor.
 * Before every step the runner checks, in order: the step limit, the
 * runtime limit and the governance pause. A step that is running is never
 * interrupted (each step does bounded reads and record writes only); the
 * next step checks again (6.5 in-flight rule).
 */
export type CycleStep =
  | { kind: "agent"; agent_id: string }
  | { kind: "sync_approvals" }
  | { kind: "evaluate_outcomes" }

export type StepLog = {
  step: string
  status: "done" | "skipped" | "stopped"
  code: string
  at: string
  counts?: Record<string, number>
}

export type CycleLimits = { max_steps: number; max_runtime_ms: number }

export type CycleRunResult = {
  status: "completed" | "paused" | "limit_reached"
  stop_reason: string | null
  steps_done: number
  log: StepLog[]
}

export type CycleDeps = {
  now(): number
  isPaused(scope: PauseScope): Promise<boolean>
  /** Runs of this agent today before this cycle (6.7 max_runs_per_day). */
  runsToday(agent_id: string): number
  execute(
    step: CycleStep
  ): Promise<{ code: string; counts?: Record<string, number> }>
}

/**
 * Probe action for the cycle's own bookkeeping steps: a read action with no
 * domain scope, so global, store and `read` category pauses stop them.
 */
export const SYSTEM_PAUSE_ACTION = "support.draft"

export function stepName(step: CycleStep): string {
  return step.kind === "agent" ? `agent:${step.agent_id}` : step.kind
}

/** The pause scope that must be clear before the step runs (6.5). */
export function pauseScopeFor(step: CycleStep, store_id: string): PauseScope {
  if (step.kind === "agent") {
    const agent = lookupAgent(step.agent_id)
    return {
      // An unknown agent gets an unknown action, which governance treats as paused.
      action: agent?.allowed_actions[0] ?? "unknown.agent",
      store_id,
      agent_id: step.agent_id,
    }
  }
  return { action: SYSTEM_PAUSE_ACTION, store_id, agent_id: null }
}

/** Every enabled agent in catalogue order, then approvals sync and outcome evaluation. */
export function planCycle(): CycleStep[] {
  return [
    ...enabledAgents().map((a) => ({ kind: "agent" as const, agent_id: a.id })),
    { kind: "sync_approvals" as const },
    { kind: "evaluate_outcomes" as const },
  ]
}

/** Clamped limits; out-of-range input falls back to the default. */
export function cycleLimits(input: {
  max_steps?: number
  max_runtime_ms?: number
}): CycleLimits {
  const steps = input.max_steps
  const runtime = input.max_runtime_ms
  return {
    max_steps:
      Number.isSafeInteger(steps) && (steps as number) >= 1
        ? Math.min(steps as number, CYCLE_LIMITS.max_max_steps)
        : CYCLE_LIMITS.default_max_steps,
    max_runtime_ms:
      Number.isSafeInteger(runtime) &&
      (runtime as number) >= CYCLE_LIMITS.min_max_runtime_ms
        ? Math.min(runtime as number, CYCLE_LIMITS.max_max_runtime_ms)
        : CYCLE_LIMITS.default_max_runtime_ms,
  }
}

/**
 * Runs the plan within the limits. A step error propagates: the caller
 * dead-letters the cycle (6.8) with the log so far.
 */
export async function runCycleSteps(
  plan: readonly CycleStep[],
  limits: CycleLimits,
  store_id: string,
  started_at_ms: number,
  deps: CycleDeps,
  log: StepLog[] = []
): Promise<CycleRunResult> {
  let steps_done = 0
  const at = () => new Date(deps.now()).toISOString()
  const stop = (
    status: CycleRunResult["status"],
    reason: string,
    step: CycleStep
  ): CycleRunResult => {
    log.push({
      step: stepName(step),
      status: "stopped",
      code: reason,
      at: at(),
    })
    return { status, stop_reason: reason, steps_done, log }
  }
  for (const step of plan) {
    if (steps_done >= limits.max_steps)
      return stop("limit_reached", "max_steps", step)
    if (deps.now() - started_at_ms >= limits.max_runtime_ms) {
      return stop("limit_reached", "max_runtime", step)
    }
    if (await deps.isPaused(pauseScopeFor(step, store_id))) {
      return stop("paused", "paused", step)
    }
    if (step.kind === "agent") {
      const agent = lookupAgent(step.agent_id)
      if (!agent || !agent.enabled) {
        log.push({
          step: stepName(step),
          status: "skipped",
          code: "agent_not_enabled",
          at: at(),
        })
        continue
      }
      if (deps.runsToday(agent.id) >= agent.max_runs_per_day) {
        log.push({
          step: stepName(step),
          status: "skipped",
          code: "daily_run_limit",
          at: at(),
        })
        continue
      }
    }
    const r = await deps.execute(step)
    steps_done += 1
    log.push({
      step: stepName(step),
      status: "done",
      code: r.code,
      at: at(),
      ...(r.counts ? { counts: r.counts } : {}),
    })
  }
  return { status: "completed", stop_reason: null, steps_done, log }
}

/** Agent runs per agent id in a set of cycle logs (for max_runs_per_day). */
export function countAgentRuns(
  logs: readonly (readonly StepLog[])[]
): Map<string, number> {
  const out = new Map<string, number>()
  for (const log of logs) {
    for (const entry of log) {
      if (entry.status !== "done" || !entry.step.startsWith("agent:")) continue
      const id = entry.step.slice("agent:".length)
      out.set(id, (out.get(id) ?? 0) + 1)
    }
  }
  return out
}
