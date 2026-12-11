import { enabledAgents, lookupAgent } from "../../lib/governance/agents"
import {
  countAgentRuns,
  cycleLimits,
  planCycle,
  runCycleSteps,
  type CycleStep,
  type StepLog,
} from "../../lib/commerce-ceo/cycle"
import { CommerceCeoError } from "../../lib/commerce-ceo/errors"
import {
  EVALUATE_AFTER_MS,
  evaluateOutcome,
} from "../../lib/commerce-ceo/outcome"
import {
  runAgentRules,
  type Recommendation,
  type TargetInForce,
} from "../../lib/commerce-ceo/rules"
import { POLICY_VERSION } from "../../lib/governance/policy"
import { mergeTargets } from "../../lib/commerce-ceo/state"
import type {
  BusinessState,
  CycleKind,
  MetricKey,
} from "../../lib/commerce-ceo/types"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionKind,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import {
  acEnvironment,
  resolveGovernance,
  type GovernanceActor,
  type GovernancePort,
} from "../../lib/ops/governance-port"
import { COMMERCE_CEO_MODULE } from "../../modules/commerce-ceo"
import type CommerceCeoModuleService from "../../modules/commerce-ceo/service"
import type { CycleRow } from "../../modules/commerce-ceo/service"
import { readBusinessState } from "./sources"

/**
 * Operating cycle executor (6.8, brief deliverable 4) in the app container.
 * The cycle reads the business state once, runs each enabled agent's
 * deterministic rules, records decisions, asks governance for approvals of
 * recommended actions (as the agent actor, never as a user), mirrors
 * approval answers and evaluates outcomes. It executes no external or
 * financial action and sends nothing: an approved recommendation is carried
 * out by the owning package's own governed flow.
 */
type Container = { resolve: (key: string) => unknown }

/** The governance service methods the cycle uses besides the port (6.3). */
export type ApprovalGateway = {
  requestApproval(
    input: {
      action: string
      effect_mode: "live" | "simulation"
      store_id: string | null
      resource: { type: string; id: string }
      params: Record<string, unknown>
      reason_code: string
      evidence: Record<string, unknown>
    },
    actor: GovernanceActor
  ): Promise<{ id: string }>
  getApproval(
    id: string,
    scope: { store_id?: string | null }
  ): Promise<{ decision: string }>
  listApprovals?(filter: {
    store_id: string
    action: string
    decision: "pending"
    limit: number
  }): Promise<{ id: string; evidence: unknown }[]>
}

export type CeoService = Pick<
  CommerceCeoModuleService,
  | "claimCycle"
  | "finishCycle"
  | "deadLetterCycle"
  | "linkCycleException"
  | "getCycle"
  | "holdsLease"
  | "listObjectives"
  | "cycleLogsSince"
  | "findOpenDecision"
  | "recordDecision"
  | "linkApproval"
  | "markBlocked"
  | "awaitingApproval"
  | "syncApprovalStatus"
  | "dueForOutcome"
  | "recordOutcome"
>

export type CeoDeps = {
  ceo: CeoService
  governance: GovernancePort
  approvals: ApprovalGateway | null
  exceptions: ExceptionPort | null
  readState(store_id: string, now: Date): Promise<BusinessState>
  now(): number
  effect_mode: "live" | "simulation"
  warn(code: string): void
}

/**
 * Exception kind for a dead-lettered cycle. PROPOSED for contract v1.3
 * (exception-port.ts is CEO-owned): until the kind exists the exception
 * module refuses it, the cycle stays `dead_lettered` with no exception link
 * and a warning is logged.
 */
export const DEAD_LETTER_KIND = "operating_cycle_failed" as ExceptionKind

function isApprovalGateway(v: unknown): v is ApprovalGateway {
  const g = v as Partial<ApprovalGateway> | null
  return (
    !!g &&
    typeof g.requestApproval === "function" &&
    typeof g.getApproval === "function"
  )
}

function optional<T>(
  container: Container,
  key: string,
  guard: (v: unknown) => v is T
): T | null {
  try {
    const v = container.resolve(key)
    return guard(v) ? v : null
  } catch {
    return null
  }
}

export function resolveDeps(container: Container): CeoDeps {
  const logger = optional(
    container,
    "logger",
    (v): v is { warn(m: string): void } =>
      typeof (v as { warn?: unknown })?.warn === "function"
  )
  return {
    ceo: container.resolve(COMMERCE_CEO_MODULE) as CeoService,
    governance: resolveGovernance(container),
    approvals: optional(container, "governance", isApprovalGateway),
    exceptions: optional(
      container,
      EXCEPTION_PORT_KEY,
      (v): v is ExceptionPort =>
        typeof (v as { open?: unknown })?.open === "function"
    ),
    readState: (store_id, now) => readBusinessState(container, store_id, now),
    now: () => Date.now(),
    effect_mode: acEnvironment() === "production" ? "live" : "simulation",
    warn: (code) => logger?.warn(`[commerce_ceo] ${code}`),
  }
}

const APPROVAL_STATUS: Record<
  string,
  "approved" | "rejected" | "expired" | "cancelled"
> = {
  approved: "approved",
  rejected: "rejected",
  revision_requested: "rejected",
  expired: "expired",
  cancelled: "cancelled",
}

function errorCode(e: unknown): string {
  const code = (e as { code?: unknown })?.code
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code)
    ? code
    : "step_failed"
}

const LEASE_LOST = "cycle_lease_lost"

function isLeaseLost(e: unknown): boolean {
  return (e as { code?: unknown })?.code === LEASE_LOST
}

/** Stops a cycle that lost its lease (dead-lettered as stale) before it writes (review L2). */
async function requireLease(deps: CeoDeps, cycle: CycleRow): Promise<void> {
  if (!(await deps.ceo.holdsLease(cycle.id, cycle.store_id))) {
    throw new CommerceCeoError(
      LEASE_LOST,
      409,
      "the cycle no longer holds its lease"
    )
  }
}

/**
 * A pending approval already requested for this decision (review L3):
 * governance requestApproval has no idempotency key, so a retried request
 * first looks for one bound to the decision id in its evidence.
 */
async function findRequestedApproval(
  approvals: ApprovalGateway,
  store_id: string,
  action: string,
  decision_id: string
): Promise<string | null> {
  if (!approvals.listApprovals) return null
  const pending = await approvals.listApprovals({
    store_id,
    action,
    decision: "pending",
    limit: 100,
  })
  const hit = pending.find(
    (a) =>
      (a.evidence as { decision_id?: unknown } | null)?.decision_id ===
      decision_id
  )
  return hit?.id ?? null
}

async function runAgentStep(
  deps: CeoDeps,
  cycle: CycleRow,
  agent_id: string,
  state: BusinessState,
  targets: ReadonlyMap<MetricKey, TargetInForce>
) {
  const agent = lookupAgent(agent_id)
  if (!agent) return { code: "agent_unknown" }
  const { decisions, notes } = runAgentRules(agent, state, targets)
  let recorded = 0
  let deduped = 0
  let approvals = 0
  let blocked = 0
  let held = 0
  for (const draft of decisions) {
    await requireLease(deps, cycle)
    let decision = await deps.ceo.findOpenDecision(
      cycle.store_id,
      agent.id,
      draft.trigger
    )
    if (decision) {
      deduped += 1
    } else {
      const r = await deps.ceo.recordDecision(
        cycle.store_id,
        cycle.id,
        draft,
        `cyc:${cycle.id}:${agent.id}:${draft.trigger}`,
        POLICY_VERSION
      )
      decision = r.decision
      if (r.created) recorded += 1
    }
    // An open decision of an earlier cycle whose request was held by a
    // pause (or lost in a crash) is requested again here.
    const rec = decision.recommendation as Recommendation
    if (
      rec?.kind !== "action" ||
      decision.approval_id ||
      decision.execution_status !== "recorded"
    ) {
      continue
    }
    if (!agent.allowed_actions.includes(rec.action) || !deps.approvals) {
      await deps.ceo.markBlocked(decision.id, cycle.store_id)
      blocked += 1
      continue
    }
    // Governance requestApproval checks no pause, so the cycle checks the
    // requested action itself, not only the agent's first action (review M2).
    if (
      await deps.governance.isPaused({
        action: rec.action,
        store_id: cycle.store_id,
        agent_id: agent.id,
      })
    ) {
      held += 1
      continue
    }
    try {
      const approval_id =
        (await findRequestedApproval(
          deps.approvals,
          cycle.store_id,
          rec.action,
          decision.id
        )) ??
        (
          await deps.approvals.requestApproval(
            {
              action: rec.action,
              effect_mode: deps.effect_mode,
              store_id: cycle.store_id,
              resource: rec.resource,
              params: rec.params,
              reason_code: rec.reason_code,
              evidence: {
                decision_id: decision.id,
                trigger: decision.trigger,
                objective_version: decision.objective_version,
              },
            },
            { type: "agent", id: agent.id }
          )
        ).id
      await requireLease(deps, cycle)
      await deps.ceo.linkApproval(decision.id, cycle.store_id, approval_id)
      approvals += 1
    } catch (e) {
      if (isLeaseLost(e)) throw e
      deps.warn(`approval_request_failed:${errorCode(e)}`)
      await deps.ceo.markBlocked(decision.id, cycle.store_id)
      blocked += 1
    }
  }
  return {
    code: decisions.length ? "decisions_recorded" : "nothing_to_decide",
    counts: {
      recorded,
      deduped,
      approvals_requested: approvals,
      blocked,
      held_by_pause: held,
      unavailable: notes.filter((n) => n.code === "source_unavailable").length,
      met: notes.filter((n) => n.code === "target_met").length,
    },
  }
}

async function syncApprovals(deps: CeoDeps, cycle: CycleRow) {
  if (!deps.approvals) return { code: "approvals_unavailable" }
  const waiting = await deps.ceo.awaitingApproval(cycle.store_id)
  let changed = 0
  let failed = 0
  for (const d of waiting) {
    try {
      const a = await deps.approvals.getApproval(d.approval_id as string, {
        store_id: cycle.store_id,
      })
      const status = APPROVAL_STATUS[a.decision]
      if (status) await requireLease(deps, cycle)
      if (
        status &&
        (await deps.ceo.syncApprovalStatus(d.id, cycle.store_id, status))
      )
        changed += 1
    } catch (e) {
      if (isLeaseLost(e)) throw e
      failed += 1
      deps.warn(`approval_read_failed:${errorCode(e)}`)
    }
  }
  return {
    code: "approvals_synced",
    counts: { checked: waiting.length, changed, failed },
  }
}

async function evaluateOutcomes(
  deps: CeoDeps,
  cycle: CycleRow,
  state: BusinessState
) {
  const now = new Date(deps.now())
  const due = await deps.ceo.dueForOutcome(
    cycle.store_id,
    new Date(now.getTime() - EVALUATE_AFTER_MS)
  )
  let evaluated = 0
  let proposals = 0
  for (const d of due) {
    const outcome = evaluateOutcome(d, state, now)
    if (!outcome) continue
    await requireLease(deps, cycle)
    const r = await deps.ceo.recordOutcome(d.id, cycle.store_id, outcome)
    evaluated += 1
    if (r.learning?.proposal_status === "proposed") proposals += 1
  }
  return {
    code: "outcomes_evaluated",
    counts: { due: due.length, evaluated, proposals },
  }
}

/** Opens the dead-letter exception for a cycle and links it (best effort, deduped per cycle). */
export async function openDeadLetter(
  deps: CeoDeps,
  cycle: CycleRow
): Promise<void> {
  if (!deps.exceptions) {
    deps.warn("dead_letter_exception_port_missing")
    return
  }
  try {
    const r = await deps.exceptions.open({
      kind: DEAD_LETTER_KIND,
      severity: "medium",
      store_id: cycle.store_id,
      order_id: null,
      subject_type: "operating_cycle",
      subject_id: cycle.id,
      dedupe_key: `operating_cycle:${cycle.id}`,
      reason_code: cycle.error_code ?? "step_failed",
      evidence: {
        cycle_id: cycle.id,
        steps_done: cycle.steps_done,
        stop_reason: cycle.stop_reason,
        error_code: cycle.error_code,
      },
      responsible_role: "operations",
      recommended_action: "review_failed_cycle",
      retry_eligible: false,
      approval_required: false,
    })
    await deps.ceo.linkCycleException(cycle.id, cycle.store_id, r.id)
  } catch (e) {
    deps.warn(`dead_letter_exception_failed:${errorCode(e)}`)
  }
}

/** Runs a claimed (running) cycle to its end state. Never throws for a step failure. */
export async function runClaimedCycle(
  deps: CeoDeps,
  cycle: CycleRow
): Promise<CycleRow> {
  const log: StepLog[] = []
  const started = deps.now()
  try {
    const now = new Date(started)
    const state = await deps.readState(cycle.store_id, now)
    const objectives = await deps.ceo.listObjectives(cycle.store_id)
    const { targets } = mergeTargets(objectives)
    const dayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    )
    const runs = countAgentRuns(
      await deps.ceo.cycleLogsSince(cycle.store_id, dayStart)
    )
    const result = await runCycleSteps(
      planCycle(),
      { max_steps: cycle.max_steps, max_runtime_ms: cycle.max_runtime_ms },
      cycle.store_id,
      started,
      {
        now: deps.now,
        isPaused: (scope) => deps.governance.isPaused(scope),
        runsToday: (id) => runs.get(id) ?? 0,
        execute: (step: CycleStep) => {
          if (step.kind === "agent")
            return runAgentStep(deps, cycle, step.agent_id, state, targets)
          if (step.kind === "sync_approvals") return syncApprovals(deps, cycle)
          return evaluateOutcomes(deps, cycle, state)
        },
      },
      log
    )
    return await deps.ceo.finishCycle(cycle.id, cycle.store_id, result)
  } catch (e) {
    // Lost lease: the claimer already dead-lettered this cycle and opened its exception.
    if (isLeaseLost(e)) return deps.ceo.getCycle(cycle.id, cycle.store_id)
    const dead = await deps.ceo.deadLetterCycle(
      cycle.id,
      cycle.store_id,
      errorCode(e),
      log
    )
    await openDeadLetter(deps, dead)
    return deps.ceo.getCycle(cycle.id, cycle.store_id)
  }
}

export type StartCycleInput = {
  store_id: string
  kind: CycleKind
  idempotency_key: string
  max_steps?: number
  max_runtime_ms?: number
}

/** Claims a cycle (dead-lettering stale ones). Returns the claimed or existing cycle. */
export async function claimCycle(
  deps: CeoDeps,
  input: StartCycleInput,
  actor: GovernanceActor
): Promise<{ cycle: CycleRow; created: boolean }> {
  if (actor.type !== "admin" && actor.type !== "system") {
    // Agents never start cycles (they are what a cycle runs).
    throw new CommerceCeoError(
      "forbidden",
      403,
      "only an admin user or the scheduler starts a cycle"
    )
  }
  const limits = cycleLimits(input)
  const claimed = await deps.ceo.claimCycle(
    {
      store_id: input.store_id,
      kind: input.kind,
      idempotency_key: input.idempotency_key,
      ...limits,
    },
    actor
  )
  for (const stale of claimed.stale) await openDeadLetter(deps, stale)
  return { cycle: claimed.cycle, created: claimed.created }
}

/** Number of agents a default cycle runs (for docs and tests). */
export const ENABLED_AGENT_COUNT = enabledAgents().length
