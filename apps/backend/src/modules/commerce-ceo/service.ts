import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type { StepLog } from "../../lib/commerce-ceo/cycle"
import {
  CommerceCeoError,
  invalid,
  notFound,
} from "../../lib/commerce-ceo/errors"
import { suggestRuleChange, type Outcome } from "../../lib/commerce-ceo/outcome"
import type { DecisionDraft } from "../../lib/commerce-ceo/rules"
import {
  objectiveInput,
  type ObjectiveInput,
} from "../../lib/commerce-ceo/state"
import {
  CODE,
  CYCLE_LIMITS,
  CYCLE_STATUSES,
  DECISION_EXECUTION_STATUSES,
  DECISION_REF,
  ID,
  OBJECTIVE_KEY,
  REPORT_KINDS,
  type CycleKind,
  type CycleStatus,
  type DecisionExecutionStatus,
  type ObjectiveTarget,
  type ProposalStatus,
  type ReportKind,
} from "../../lib/commerce-ceo/types"
import type { GovernanceActor } from "../../lib/ops/governance-port"
import BusinessDecision from "./models/business-decision"
import BusinessObjective from "./models/business-objective"
import BusinessReport from "./models/business-report"
import LearningRecord from "./models/learning-record"
import OperatingCycle from "./models/operating-cycle"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type ObjectiveRow = {
  id: string
  store_id: string
  key: string
  version: number
  targets: ObjectiveTarget[]
  status: "active" | "superseded"
  note_code: string | null
  set_by: string
  set_at: Date
}

export type DecisionRow = {
  id: string
  store_id: string
  cycle_id: string | null
  agent_id: string
  idempotency_key: string
  trigger: string
  objective_version: string
  evidence: unknown[]
  alternatives: unknown[]
  recommendation: Record<string, unknown>
  expected_impact: Record<string, unknown>
  risk: "low" | "medium" | "high"
  confidence_bp: number
  financial_impact_minor: number | null
  financial_impact_label: string
  rules_version: string
  policy_version: string | null
  approval_id: string | null
  execution_status: DecisionExecutionStatus
  outcome: Record<string, unknown> | null
  outcome_evaluated_at: Date | null
  created_at: Date
}

export type CycleRow = {
  id: string
  store_id: string
  kind: CycleKind
  idempotency_key: string
  status: CycleStatus
  max_steps: number
  max_runtime_ms: number
  steps_done: number
  started_at: Date
  finished_at: Date | null
  stop_reason: string | null
  step_log: StepLog[]
  requested_by_type: string
  requested_by: string
  error_code: string | null
  exception_id: string | null
}

export type LearningRow = {
  id: string
  store_id: string
  decision_id: string
  agent_id: string
  rule_id: string
  outcome_met: boolean | null
  observation: Record<string, unknown>
  suggested_change: Record<string, unknown> | null
  proposal_status: ProposalStatus
  decided_by: string | null
  decided_at: Date | null
  decision_ref: string | null
  created_at: Date
}

export type ReportRow = {
  id: string
  store_id: string
  kind: ReportKind
  period_start: Date
  period_end: Date
  idempotency_key: string
  body: Record<string, unknown>
  generated_by_type: string
  generated_by: string
  created_at: Date
}

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const date = (v: unknown) => (v ? new Date(v as string) : null)
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

const toObjective = (r: Record<string, any>): ObjectiveRow => ({
  id: r.id,
  store_id: r.store_id,
  key: r.key,
  version: Number(r.version),
  targets: json(r.targets),
  status: r.status,
  note_code: r.note_code ?? null,
  set_by: r.set_by,
  set_at: new Date(r.set_at),
})
const toDecision = (r: Record<string, any>): DecisionRow => ({
  id: r.id,
  store_id: r.store_id,
  cycle_id: r.cycle_id ?? null,
  agent_id: r.agent_id,
  idempotency_key: r.idempotency_key,
  trigger: r.trigger,
  objective_version: r.objective_version,
  evidence: json(r.evidence),
  alternatives: json(r.alternatives),
  recommendation: json(r.recommendation),
  expected_impact: json(r.expected_impact),
  risk: r.risk,
  confidence_bp: Number(r.confidence_bp),
  financial_impact_minor: num(r.financial_impact_minor),
  financial_impact_label: r.financial_impact_label,
  rules_version: r.rules_version,
  policy_version: r.policy_version ?? null,
  approval_id: r.approval_id ?? null,
  execution_status: r.execution_status,
  outcome: r.outcome ? json(r.outcome) : null,
  outcome_evaluated_at: date(r.outcome_evaluated_at),
  created_at: new Date(r.created_at),
})
const toCycle = (r: Record<string, any>): CycleRow => ({
  id: r.id,
  store_id: r.store_id,
  kind: r.kind,
  idempotency_key: r.idempotency_key,
  status: r.status,
  max_steps: Number(r.max_steps),
  max_runtime_ms: Number(r.max_runtime_ms),
  steps_done: Number(r.steps_done),
  started_at: new Date(r.started_at),
  finished_at: date(r.finished_at),
  stop_reason: r.stop_reason ?? null,
  step_log: json(r.step_log) ?? [],
  requested_by_type: r.requested_by_type,
  requested_by: r.requested_by,
  error_code: r.error_code ?? null,
  exception_id: r.exception_id ?? null,
})
const toLearning = (r: Record<string, any>): LearningRow => ({
  id: r.id,
  store_id: r.store_id,
  decision_id: r.decision_id,
  agent_id: r.agent_id,
  rule_id: r.rule_id,
  outcome_met: r.outcome_met ?? null,
  observation: json(r.observation),
  suggested_change: r.suggested_change ? json(r.suggested_change) : null,
  proposal_status: r.proposal_status,
  decided_by: r.decided_by ?? null,
  decided_at: date(r.decided_at),
  decision_ref: r.decision_ref ?? null,
  created_at: new Date(r.created_at),
})
const toReport = (r: Record<string, any>): ReportRow => ({
  id: r.id,
  store_id: r.store_id,
  kind: r.kind,
  period_start: new Date(r.period_start),
  period_end: new Date(r.period_end),
  idempotency_key: r.idempotency_key,
  body: json(r.body),
  generated_by_type: r.generated_by_type,
  generated_by: r.generated_by,
  created_at: new Date(r.created_at),
})

const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new CommerceCeoError(
    "write_forbidden",
    403,
    "commerce CEO records change only through the service methods"
  )
}

function requireId(v: unknown, label: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw invalid(`${label} is invalid`)
  return v
}

function requireActor(actor: GovernanceActor | undefined): GovernanceActor {
  if (
    !actor ||
    !["admin", "system", "agent"].includes(actor.type) ||
    typeof actor.id !== "string" ||
    !ID.test(actor.id)
  ) {
    throw invalid("actor is invalid")
  }
  return actor
}

/** Only a signed-in admin user (2.2): agents and system actors never decide. */
function requireAdmin(actor: GovernanceActor | undefined): GovernanceActor {
  const a = requireActor(actor)
  if (a.type !== "admin") {
    throw new CommerceCeoError(
      "forbidden",
      403,
      "only a signed-in admin user may do this"
    )
  }
  return a
}

function page(p: { limit?: number; offset?: number } = {}) {
  return {
    limit: Math.min(Math.max(Math.trunc(p.limit ?? 50), 1), 100),
    offset: Math.max(Math.trunc(p.offset ?? 0), 0),
  }
}

/**
 * commerce_ceo module (commerce-operations.md 6.7, 6.8; AG-011-02): its own
 * tables only. Module services run in isolated containers, so business
 * state, governance and exceptions are read and called by the workflow in
 * the app container, which passes results in here. Generated writers are
 * disabled; every change goes through a method below, and every read and
 * write filters by `store_id`.
 */
class CommerceCeoModuleService extends MedusaService({
  BusinessObjective,
  BusinessDecision,
  OperatingCycle,
  LearningRecord,
  BusinessReport,
}) {
  createBusinessObjectives = refuse
  updateBusinessObjectives = refuse
  deleteBusinessObjectives = refuse
  softDeleteBusinessObjectives = refuse
  restoreBusinessObjectives = refuse
  createBusinessDecisions = refuse
  updateBusinessDecisions = refuse
  deleteBusinessDecisions = refuse
  softDeleteBusinessDecisions = refuse
  restoreBusinessDecisions = refuse
  createOperatingCycles = refuse
  updateOperatingCycles = refuse
  deleteOperatingCycles = refuse
  softDeleteOperatingCycles = refuse
  restoreOperatingCycles = refuse
  createLearningRecords = refuse
  updateLearningRecords = refuse
  deleteLearningRecords = refuse
  softDeleteLearningRecords = refuse
  restoreLearningRecords = refuse
  createBusinessReports = refuse
  updateBusinessReports = refuse
  deleteBusinessReports = refuse
  softDeleteBusinessReports = refuse
  restoreBusinessReports = refuse

  // ----- objectives ------------------------------------------------------------

  /** New version of an objective; the previous active version is superseded. Admin user only. */
  @InjectTransactionManager()
  async setObjective(
    store_id: string,
    input: ObjectiveInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ObjectiveRow> {
    const a = requireAdmin(actor)
    requireId(store_id, "store_id")
    const parsed = objectiveInput.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw invalid(
        `${issue.path.join(".") || "objective"}: ${issue.message}`.slice(0, 300)
      )
    }
    const v = parsed.data
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `ceo_objective:${store_id}:${v.key}`,
    ])
    const [{ max }] = await sql.execute(
      `select coalesce(max("version"), 0)::int as max from "business_objective" where "store_id" = ? and "key" = ? and "deleted_at" is null`,
      [store_id, v.key]
    )
    await sql.execute(
      `update "business_objective" set "status" = 'superseded', "updated_at" = now() where "store_id" = ? and "key" = ? and "status" = 'active' and "deleted_at" is null`,
      [store_id, v.key]
    )
    const rows = await sql.execute(
      `insert into "business_objective" ("id", "store_id", "key", "version", "targets", "status", "note_code", "set_by", "set_at")
       values (?, ?, ?, ?, ?::jsonb, 'active', ?, ?, now()) returning *`,
      [
        generateEntityId(undefined, "bobj"),
        store_id,
        v.key,
        Number(max) + 1,
        JSON.stringify(v.targets),
        v.note_code ?? null,
        a.id,
      ]
    )
    return toObjective(rows[0])
  }

  /** Active objectives of the store, or every version with `history`. */
  @InjectManager()
  async listObjectives(
    store_id: string,
    filter: { key?: string; history?: boolean } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ObjectiveRow[]> {
    requireId(store_id, "store_id")
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [store_id]
    if (filter.key !== undefined) {
      if (!OBJECTIVE_KEY.test(filter.key)) throw invalid("key is invalid")
      where.push(`"key" = ?`)
      params.push(filter.key)
    }
    if (!filter.history) where.push(`"status" = 'active'`)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "business_objective" where ${where.join(" and ")} order by "key" asc, "version" desc limit 200`,
      params
    )
    return rows.map(toObjective)
  }

  /** Stores with at least one active objective (the scheduled jobs' store list). */
  @InjectManager()
  async storesWithObjectives(
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct "store_id" from "business_objective" where "status" = 'active' and "deleted_at" is null order by "store_id" limit 500`
    )
    return rows.map((r) => r.store_id)
  }

  // ----- decisions -------------------------------------------------------------

  /**
   * Stores a decision draft. Idempotent per key: a repeat returns the first
   * row (`created: false`). A key that exists for another store is a conflict.
   */
  @InjectManager()
  async recordDecision(
    store_id: string,
    cycle_id: string | null,
    draft: DecisionDraft,
    idempotency_key: string,
    policy_version: string | null = null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ decision: DecisionRow; created: boolean }> {
    requireId(store_id, "store_id")
    if (cycle_id !== null) requireId(cycle_id, "cycle_id")
    if (
      typeof idempotency_key !== "string" ||
      idempotency_key.length < 1 ||
      idempotency_key.length > 256
    ) {
      throw invalid("idempotency_key is invalid")
    }
    if (
      !Number.isSafeInteger(draft.confidence_bp) ||
      draft.confidence_bp < 0 ||
      draft.confidence_bp > 10000
    ) {
      throw invalid("confidence_bp is invalid")
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "business_decision" ("id", "store_id", "cycle_id", "agent_id", "idempotency_key", "trigger", "objective_version", "evidence", "alternatives", "recommendation", "expected_impact", "risk", "confidence_bp", "financial_impact_minor", "raw_financial_impact_minor", "financial_impact_label", "rules_version", "policy_version", "execution_status")
       values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?, null, null, ?, ?, ?, 'recorded')
       on conflict ("idempotency_key") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "bdec"),
        store_id,
        cycle_id,
        draft.agent_id,
        idempotency_key,
        draft.trigger,
        draft.objective_version,
        JSON.stringify(draft.evidence),
        JSON.stringify(draft.alternatives),
        JSON.stringify(draft.recommendation),
        JSON.stringify(draft.expected_impact),
        draft.risk,
        draft.confidence_bp,
        draft.financial_impact_label,
        draft.rules_version,
        policy_version,
      ]
    )
    if (rows[0]) return { decision: toDecision(rows[0]), created: true }
    const existing = await sql.execute(
      `select * from "business_decision" where "idempotency_key" = ?`,
      [idempotency_key]
    )
    if (!existing[0] || existing[0].store_id !== store_id) {
      throw new CommerceCeoError(
        "idempotency_conflict",
        409,
        "key belongs to another record"
      )
    }
    return { decision: toDecision(existing[0]), created: false }
  }

  /** An open decision (no outcome, still live) for the same agent and trigger. */
  @InjectManager()
  async findOpenDecision(
    store_id: string,
    agent_id: string,
    trigger: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DecisionRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "business_decision" where "store_id" = ? and "agent_id" = ? and "trigger" = ? and "outcome" is null
       and "execution_status" in ('recorded', 'awaiting_approval', 'approved') and "deleted_at" is null
       order by "created_at" desc limit 1`,
      [requireId(store_id, "store_id"), agent_id, trigger]
    )
    return rows[0] ? toDecision(rows[0]) : null
  }

  /** Links the approval request once; a decision with a link keeps it. */
  @InjectManager()
  async linkApproval(
    id: string,
    store_id: string,
    approval_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DecisionRow> {
    requireId(approval_id, "approval_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "business_decision" set "approval_id" = ?, "execution_status" = 'awaiting_approval', "updated_at" = now()
       where "id" = ? and "store_id" = ? and "approval_id" is null and "execution_status" = 'recorded' and "deleted_at" is null returning *`,
      [approval_id, requireId(id, "id"), requireId(store_id, "store_id")]
    )
    if (rows[0]) return toDecision(rows[0])
    return this.getDecision(id, store_id, sharedContext)
  }

  /** Marks a decision whose approval request could not be made as blocked. */
  @InjectManager()
  async markBlocked(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "business_decision" set "execution_status" = 'blocked', "updated_at" = now()
       where "id" = ? and "store_id" = ? and "execution_status" = 'recorded' and "approval_id" is null and "deleted_at" is null`,
      [requireId(id, "id"), requireId(store_id, "store_id")]
    )
  }

  /** Mirrors the governance approval decision (awaiting_approval → approved | rejected | expired | cancelled). */
  @InjectManager()
  async syncApprovalStatus(
    id: string,
    store_id: string,
    status: "approved" | "rejected" | "expired" | "cancelled",
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    if (!["approved", "rejected", "expired", "cancelled"].includes(status)) {
      throw invalid("status is invalid")
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "business_decision" set "execution_status" = ?, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "execution_status" = 'awaiting_approval' and "deleted_at" is null returning "id"`,
      [status, requireId(id, "id"), requireId(store_id, "store_id")]
    )
    return rows.length > 0
  }

  /** Decisions waiting for a governance answer, oldest first. */
  @InjectManager()
  async awaitingApproval(
    store_id: string,
    limit: number = CYCLE_LIMITS.batch,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DecisionRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "business_decision" where "store_id" = ? and "execution_status" = 'awaiting_approval' and "approval_id" is not null and "deleted_at" is null
       order by "updated_at" asc, "id" asc limit ?`,
      [requireId(store_id, "store_id"), page({ limit }).limit]
    )
    return rows.map(toDecision)
  }

  /** Decisions without an outcome created before `before`, oldest first. */
  @InjectManager()
  async dueForOutcome(
    store_id: string,
    before: Date,
    limit: number = CYCLE_LIMITS.batch,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DecisionRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "business_decision" where "store_id" = ? and "outcome" is null and "created_at" <= ? and "deleted_at" is null
       order by "created_at" asc, "id" asc limit ?`,
      [requireId(store_id, "store_id"), before, page({ limit }).limit]
    )
    return rows.map(toDecision)
  }

  /**
   * Stores the evaluated outcome once and its learning record in the same
   * transaction. When the rule's latest outcomes were all unmet, the record
   * carries a rule-change proposal for an owner; nothing is applied.
   */
  @InjectTransactionManager()
  async recordOutcome(
    id: string,
    store_id: string,
    outcome: Outcome,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ decision: DecisionRow; learning: LearningRow | null }> {
    if (
      !outcome ||
      (outcome.label !== "actual" && outcome.label !== "unknown")
    ) {
      throw invalid("outcome is invalid")
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `update "business_decision" set "outcome" = ?::jsonb, "outcome_evaluated_at" = now(), "updated_at" = now()
       where "id" = ? and "store_id" = ? and "outcome" is null and "deleted_at" is null returning *`,
      [
        JSON.stringify(outcome),
        requireId(id, "id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (!rows[0]) {
      const d = await this.getDecision(id, store_id, sharedContext)
      return { decision: d, learning: null }
    }
    const decision = toDecision(rows[0])
    const rule_id = `${decision.agent_id}:${decision.trigger}`
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `ceo_learning:${store_id}:${rule_id}`,
    ])
    const outcome_met = outcome.label === "actual" ? outcome.met : null
    const recent = await sql.execute(
      `select "outcome_met" from "learning_record" where "store_id" = ? and "rule_id" = ? and "deleted_at" is null order by "created_at" desc, "id" desc limit 10`,
      [store_id, rule_id]
    )
    const pending = await sql.execute(
      `select 1 from "learning_record" where "store_id" = ? and "rule_id" = ? and "proposal_status" = 'proposed' and "deleted_at" is null limit 1`,
      [store_id, rule_id]
    )
    const suggestion = pending[0]
      ? null
      : suggestRuleChange(rule_id, [
          { outcome_met },
          ...recent.map((r) => ({ outcome_met: r.outcome_met ?? null })),
        ])
    const inserted = await sql.execute(
      `insert into "learning_record" ("id", "store_id", "decision_id", "agent_id", "rule_id", "outcome_met", "observation", "suggested_change", "proposal_status")
       values (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?) on conflict ("decision_id") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "blrn"),
        store_id,
        decision.id,
        decision.agent_id,
        rule_id,
        outcome_met,
        JSON.stringify({
          outcome,
          objective_version: decision.objective_version,
        }),
        suggestion ? JSON.stringify(suggestion) : null,
        suggestion ? "proposed" : "none",
      ]
    )
    return { decision, learning: inserted[0] ? toLearning(inserted[0]) : null }
  }

  @InjectManager()
  async getDecision(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DecisionRow> {
    const sql = sharedContext.manager as unknown as Sql
    if (typeof id !== "string" || !ID.test(id)) throw notFound("decision")
    const rows = await sql.execute(
      `select * from "business_decision" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("decision")
    return toDecision(rows[0])
  }

  @InjectManager()
  async listDecisions(
    store_id: string,
    filter: {
      agent_id?: string
      execution_status?: DecisionExecutionStatus
      cycle_id?: string
      from?: Date
      to?: Date
    } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ decisions: DecisionRow[]; count: number }> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.agent_id !== undefined) {
      where.push(`"agent_id" = ?`)
      params.push(requireId(filter.agent_id, "agent_id"))
    }
    if (filter.cycle_id !== undefined) {
      where.push(`"cycle_id" = ?`)
      params.push(requireId(filter.cycle_id, "cycle_id"))
    }
    if (filter.execution_status !== undefined) {
      if (!DECISION_EXECUTION_STATUSES.includes(filter.execution_status)) {
        throw invalid("execution_status is invalid")
      }
      where.push(`"execution_status" = ?`)
      params.push(filter.execution_status)
    }
    if (filter.from !== undefined) {
      where.push(`"created_at" >= ?`)
      params.push(filter.from)
    }
    if (filter.to !== undefined) {
      where.push(`"created_at" < ?`)
      params.push(filter.to)
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "business_decision" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "business_decision" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { decisions: rows.map(toDecision), count: Number(count) }
  }

  // ----- operating cycles ------------------------------------------------------

  /**
   * Starts a cycle: idempotent per (store, key); concurrency limit 1 per
   * store (409 `cycle_running`). A running cycle past its runtime plus the
   * grace period is stale (its process died): it is dead-lettered here and
   * returned in `stale`, so the caller opens its exception.
   */
  @InjectTransactionManager()
  async claimCycle(
    input: {
      store_id: string
      kind: CycleKind
      idempotency_key: string
      max_steps: number
      max_runtime_ms: number
    },
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cycle: CycleRow; created: boolean; stale: CycleRow[] }> {
    const a = requireActor(actor)
    const store_id = requireId(input?.store_id, "store_id")
    if (input.kind !== "manual" && input.kind !== "scheduled")
      throw invalid("kind is invalid")
    if (
      typeof input.idempotency_key !== "string" ||
      !/^[A-Za-z0-9_:.-]{1,200}$/.test(input.idempotency_key)
    ) {
      throw invalid("idempotency_key is invalid")
    }
    if (
      !Number.isSafeInteger(input.max_steps) ||
      input.max_steps < 1 ||
      input.max_steps > CYCLE_LIMITS.max_max_steps ||
      !Number.isSafeInteger(input.max_runtime_ms) ||
      input.max_runtime_ms < CYCLE_LIMITS.min_max_runtime_ms ||
      input.max_runtime_ms > CYCLE_LIMITS.max_max_runtime_ms
    ) {
      throw invalid("limits are out of range")
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `ceo_cycle:${store_id}`,
    ])
    const existing = await sql.execute(
      `select * from "operating_cycle" where "store_id" = ? and "idempotency_key" = ? and "deleted_at" is null`,
      [store_id, input.idempotency_key]
    )
    if (existing[0])
      return { cycle: toCycle(existing[0]), created: false, stale: [] }
    const staleRows = await sql.execute(
      `update "operating_cycle" set "status" = 'dead_lettered', "stop_reason" = 'stale', "error_code" = 'stale_running_cycle', "finished_at" = now(), "updated_at" = now()
       where "store_id" = ? and "status" = 'running' and "deleted_at" is null
       and "started_at" + (("max_runtime_ms" + ?) * interval '1 millisecond') < now() returning *`,
      [store_id, CYCLE_LIMITS.stale_grace_ms]
    )
    const running = await sql.execute(
      `select "id" from "operating_cycle" where "store_id" = ? and "status" = 'running' and "deleted_at" is null limit 1`,
      [store_id]
    )
    if (running[0]) {
      throw new CommerceCeoError(
        "cycle_running",
        409,
        "a cycle is already running for this store"
      )
    }
    const rows = await sql.execute(
      `insert into "operating_cycle" ("id", "store_id", "kind", "idempotency_key", "status", "max_steps", "max_runtime_ms", "steps_done", "started_at", "step_log", "requested_by_type", "requested_by")
       values (?, ?, ?, ?, 'running', ?, ?, 0, now(), '[]'::jsonb, ?, ?) returning *`,
      [
        generateEntityId(undefined, "bcyc"),
        store_id,
        input.kind,
        input.idempotency_key,
        input.max_steps,
        input.max_runtime_ms,
        a.type,
        a.id,
      ]
    )
    return {
      cycle: toCycle(rows[0]),
      created: true,
      stale: staleRows.map(toCycle),
    }
  }

  /**
   * The cycle's lease (review L2): true while it is still `running` and not
   * past its runtime plus the stale grace. A cycle checks this before each
   * write, so one that was dead-lettered as stale stops writing.
   */
  @InjectManager()
  async holdsLease(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select 1 from "operating_cycle" where "id" = ? and "store_id" = ? and "status" = 'running' and "deleted_at" is null
       and "started_at" + (("max_runtime_ms" + ?) * interval '1 millisecond') >= now()`,
      [
        requireId(id, "id"),
        requireId(store_id, "store_id"),
        CYCLE_LIMITS.stale_grace_ms,
      ]
    )
    return rows.length > 0
  }

  /** Ends a running cycle with its result; a cycle that is not running is left as it is. */
  @InjectManager()
  async finishCycle(
    id: string,
    store_id: string,
    result: {
      status: "completed" | "paused" | "limit_reached"
      stop_reason: string | null
      steps_done: number
      log: StepLog[]
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CycleRow> {
    if (!["completed", "paused", "limit_reached"].includes(result?.status)) {
      throw invalid("status is invalid")
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "operating_cycle" set "status" = ?, "stop_reason" = ?, "steps_done" = ?, "step_log" = ?::jsonb, "finished_at" = now(), "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" = 'running' and "deleted_at" is null returning *`,
      [
        result.status,
        result.stop_reason,
        result.steps_done,
        JSON.stringify(result.log),
        requireId(id, "id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (rows[0]) return toCycle(rows[0])
    return this.getCycle(id, store_id, sharedContext)
  }

  /** Dead-letters a running cycle (6.8); the caller opens the exception and links it. */
  @InjectManager()
  async deadLetterCycle(
    id: string,
    store_id: string,
    error_code: string,
    log: StepLog[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CycleRow> {
    const code = CODE.test(error_code) ? error_code : "step_failed"
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "operating_cycle" set "status" = 'dead_lettered', "stop_reason" = 'error', "error_code" = ?, "step_log" = ?::jsonb, "finished_at" = now(), "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" = 'running' and "deleted_at" is null returning *`,
      [
        code,
        JSON.stringify(log ?? []),
        requireId(id, "id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (rows[0]) return toCycle(rows[0])
    return this.getCycle(id, store_id, sharedContext)
  }

  @InjectManager()
  async linkCycleException(
    id: string,
    store_id: string,
    exception_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "operating_cycle" set "exception_id" = ?, "updated_at" = now() where "id" = ? and "store_id" = ? and "exception_id" is null and "deleted_at" is null`,
      [
        requireId(exception_id, "exception_id"),
        requireId(id, "id"),
        requireId(store_id, "store_id"),
      ]
    )
  }

  @InjectManager()
  async getCycle(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CycleRow> {
    if (typeof id !== "string" || !ID.test(id)) throw notFound("cycle")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "operating_cycle" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("cycle")
    return toCycle(rows[0])
  }

  @InjectManager()
  async listCycles(
    store_id: string,
    filter: { status?: CycleStatus; from?: Date; to?: Date } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cycles: CycleRow[]; count: number }> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.status !== undefined) {
      if (!CYCLE_STATUSES.includes(filter.status))
        throw invalid("status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    if (filter.from !== undefined) {
      where.push(`"started_at" >= ?`)
      params.push(filter.from)
    }
    if (filter.to !== undefined) {
      where.push(`"started_at" < ?`)
      params.push(filter.to)
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "operating_cycle" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "operating_cycle" where ${cond} order by "started_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { cycles: rows.map(toCycle), count: Number(count) }
  }

  /** Step logs of the store's cycles started since `since` (bounded), for daily run limits. */
  @InjectManager()
  async cycleLogsSince(
    store_id: string,
    since: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StepLog[][]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "step_log" from "operating_cycle" where "store_id" = ? and "started_at" >= ? and "deleted_at" is null order by "started_at" desc limit 1000`,
      [requireId(store_id, "store_id"), since]
    )
    return rows.map((r) => json(r.step_log) ?? [])
  }

  // ----- learning --------------------------------------------------------------

  @InjectManager()
  async listLearning(
    store_id: string,
    filter: { proposal_status?: ProposalStatus } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ learning: LearningRow[]; count: number }> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.proposal_status !== undefined) {
      if (
        !["none", "proposed", "accepted", "rejected"].includes(
          filter.proposal_status
        )
      ) {
        throw invalid("proposal_status is invalid")
      }
      where.push(`"proposal_status" = ?`)
      params.push(filter.proposal_status)
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "learning_record" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "learning_record" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { learning: rows.map(toLearning), count: Number(count) }
  }

  /**
   * An admin user accepts (with the owner's D-number) or rejects a proposed
   * rule change. This records the decision only: no rule, target or agent
   * changes here; a code change goes through the normal development process.
   */
  @InjectManager()
  async decideProposal(
    id: string,
    store_id: string,
    input: { decision: "accepted" | "rejected"; decision_ref?: string | null },
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LearningRow> {
    const a = requireAdmin(actor)
    if (input?.decision !== "accepted" && input?.decision !== "rejected") {
      throw invalid("decision is invalid")
    }
    const ref = input.decision_ref ?? null
    if (
      input.decision === "accepted" &&
      (typeof ref !== "string" || !DECISION_REF.test(ref))
    ) {
      throw invalid("accepting needs the owner's decision_ref (D-number)")
    }
    if (ref !== null && (typeof ref !== "string" || !DECISION_REF.test(ref))) {
      throw invalid("decision_ref is invalid")
    }
    const sql = sharedContext.manager as unknown as Sql
    if (typeof id !== "string" || !ID.test(id))
      throw notFound("learning_record")
    const rows = await sql.execute(
      `update "learning_record" set "proposal_status" = ?, "decided_by" = ?, "decided_at" = now(), "decision_ref" = ?, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "proposal_status" = 'proposed' and "deleted_at" is null returning *`,
      [input.decision, a.id, ref, id, requireId(store_id, "store_id")]
    )
    if (rows[0]) return toLearning(rows[0])
    const found = await sql.execute(
      `select "proposal_status" from "learning_record" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!found[0]) throw notFound("learning_record")
    throw new CommerceCeoError(
      "proposal_not_open",
      409,
      "there is no open proposal on this record"
    )
  }

  @InjectManager()
  async countOpenProposals(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const [{ n }] = await sql.execute(
      `select count(*)::int as n from "learning_record" where "store_id" = ? and "proposal_status" = 'proposed' and "deleted_at" is null`,
      [requireId(store_id, "store_id")]
    )
    return Number(n)
  }

  // ----- reports ---------------------------------------------------------------

  /** Stores a report; idempotent per (store, key). */
  @InjectManager()
  async saveReport(
    input: {
      store_id: string
      kind: ReportKind
      period: { start: Date; end: Date }
      idempotency_key: string
      body: Record<string, unknown>
    },
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ report: ReportRow; created: boolean }> {
    const a = requireActor(actor)
    const store_id = requireId(input?.store_id, "store_id")
    if (!REPORT_KINDS.includes(input.kind)) throw invalid("kind is invalid")
    if (!/^[A-Za-z0-9_:.-]{1,200}$/.test(input.idempotency_key ?? "")) {
      throw invalid("idempotency_key is invalid")
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "business_report" ("id", "store_id", "kind", "period_start", "period_end", "idempotency_key", "body", "generated_by_type", "generated_by")
       values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?) on conflict ("store_id", "idempotency_key") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "brep"),
        store_id,
        input.kind,
        input.period.start,
        input.period.end,
        input.idempotency_key,
        JSON.stringify(input.body),
        a.type,
        a.id,
      ]
    )
    if (rows[0]) return { report: toReport(rows[0]), created: true }
    const existing = await sql.execute(
      `select * from "business_report" where "store_id" = ? and "idempotency_key" = ?`,
      [store_id, input.idempotency_key]
    )
    return { report: toReport(existing[0]), created: false }
  }

  @InjectManager()
  async getReport(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReportRow> {
    if (typeof id !== "string" || !ID.test(id)) throw notFound("report")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "business_report" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("report")
    return toReport(rows[0])
  }

  @InjectManager()
  async listReports(
    store_id: string,
    filter: { kind?: ReportKind } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ reports: Omit<ReportRow, "body">[]; count: number }> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.kind !== undefined) {
      if (!REPORT_KINDS.includes(filter.kind)) throw invalid("kind is invalid")
      where.push(`"kind" = ?`)
      params.push(filter.kind)
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "business_report" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select "id", "store_id", "kind", "period_start", "period_end", "idempotency_key", 'null'::jsonb as "body", "generated_by_type", "generated_by", "created_at"
       from "business_report" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return {
      reports: rows.map((r) => {
        const { body: _body, ...rest } = toReport(r)
        return rest
      }),
      count: Number(count),
    }
  }
}

export default CommerceCeoModuleService
