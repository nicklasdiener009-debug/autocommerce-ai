import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  lookupAction,
  type BudgetCategory,
} from "../../lib/governance/catalogue"
import {
  canonicalJson,
  paramsHash,
  sha256Hex,
} from "../../lib/governance/canonical"
import { GovernanceError } from "../../lib/governance/errors"
import { redactParams } from "../../lib/governance/redact"
import {
  CRITICAL_DELAY_MS,
  CRITICAL_PHRASES,
  CRITICAL_TTL_S,
  SELF_CONFIRMED,
  coolingUntil,
  criticalAction,
  criticalKindOf,
  isCriticalAction,
  type CriticalKind,
} from "../../lib/governance/self-confirm"
import { assertEventSafe, type AcEvent } from "../../lib/ops/events"
import {
  POLICY_VERSION,
  evaluate,
  isPausedBy,
  type ActivePause,
  type ApprovalView,
  type AutonomySettingView,
  type BudgetNeed,
  type Evaluation,
  type PauseScopeKind,
} from "../../lib/governance/policy"
import {
  acEnvironment,
  type AcEnvironment,
  type ActionOutcome,
  type AuthorizeRequest,
  type Authorization,
  type GovernanceActor,
  type GovernancePort,
  type PauseScope,
} from "../../lib/ops/governance-port"
import ActionApproval from "./models/action-approval"
import AuthorizationDecision from "./models/authorization-decision"
import AutonomySetting from "./models/autonomy-setting"
import BudgetAccount from "./models/budget-account"
import BudgetLimit from "./models/budget-limit"
import BudgetReservation from "./models/budget-reservation"
import PauseSwitchEvent from "./models/pause-switch-event"
import {
  ID,
  accountKey,
  approvalRequestInput,
  autonomyInput,
  autonomyScopeKey,
  budgetLimitInput,
  decideInput,
  effectiveDecision,
  forbidden,
  nextReservation,
  outcomeInput,
  parseInput,
  pauseInput,
  pauseScopeKey,
  requireActor,
  requireAdmin,
  windowStart,
  type ApprovalRequestInput,
  type AutonomyInput,
  type BudgetLimitInput,
  type PauseInput,
  type ReservationState,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }
type EventBus = {
  emit(messages: { name: string; data: unknown }[]): Promise<void>
}
type Logger = { warn(message: string): void }

export const BUDGET_OVERRUN_EVENT = "ac.governance.budget_overrun"
const GOVERNANCE_SOURCE = "governance"

export type GovernanceModuleOptions = {
  /** Overrides AC_ENVIRONMENT (tests). */
  environment?: AcEnvironment
  /** Pause cache in ms, clamped to 0..5000 (6.5). Default 1000. */
  pause_cache_ms?: number
  /**
   * Actions each runtime agent may request (6.2 step 3). The runtime agent
   * catalogue is AG-011-02's; until it is wired every agent is denied.
   */
  agent_actions?: Record<string, readonly string[]>
}

export type ApprovalRow = {
  id: string
  action: string
  effect_mode: "live" | "simulation"
  actor_type: GovernanceActor["type"]
  actor_id: string
  store_id: string | null
  resource: { type: string; id: string }
  params_hash: string
  /** Redacted canonical copy of the bound params (review M3). */
  params: Record<string, unknown>
  amount_minor: number | null
  currency: string | null
  reason_code: string
  evidence: Record<string, unknown>
  expires_at: Date
  /** Effective: a pending approval past expiry reads as expired. */
  decision: ApprovalView["decision"]
  decided_by: string | null
  decided_at: Date | null
  decision_reason_code: string | null
  consumed_at: Date | null
  consumed_by_key: string | null
  created_at: Date
}

/** A pending governance change, budget raise or live flip (B168-04b). */
export type CriticalChangeRow = ApprovalRow & {
  kind: CriticalKind
  /** The exact phrase the owner must type to confirm. */
  phrase: string
  /** Not confirmable before this time (15 minutes after the request). */
  confirm_after: Date
}

export type BudgetRow = {
  id: string
  category: BudgetCategory
  mode: "real" | "simulation"
  store_id: string | null
  period: "day" | "month" | "total"
  period_start: Date
  currency: string
  limit_minor: number | null
  limit_version: number | null
  /** Spent in the current window: reserved + committed + confirmed + uncertain. */
  spent_minor: number
  window_start: Date
}

export type ReservationRow = {
  id: string
  account_id: string
  idempotency_key: string
  amount_minor: number
  currency: string
  state: ReservationState
  action: string
  store_id: string | null
  created_at: Date
  updated_at: Date
  overrun_at: Date | null
}

export type AutonomyRow = AutonomySettingView & { set_by: string }

export type PauseRow = {
  id: string
  scope: PauseScopeKind
  target: string | null
  active: boolean
  reason: string
  set_by_type: GovernanceActor["type"]
  set_by: string
  set_at: Date
}

export type ConfirmResult = {
  /** Accounts over their limit after this confirm (6.1 budget_overrun). */
  budget_overrun: {
    account_id: string
    reservation_id: string
    store_id: string | null
    currency: string
    limit_minor: number
    spent_minor: number
  }[]
}

export type DryRun = {
  decision: Authorization["decision"]
  reasons: string[]
  level: number | null
  setting_id: string | null
  policy_version: string
  budget: BudgetNeed | null
}

const SPENT_STATES = ["reserved", "committed", "confirmed", "uncertain"]
const REAL_MAX = 5000

const notFound = (what: string) =>
  new GovernanceError(`${what}_not_found`, 404, `${what} not found`)
const conflict = (code: string, message: string) =>
  new GovernanceError(code, 409, message)

/** bigNumber columns need a raw_ twin. */
const raw = (n: number | null) =>
  n === null ? null : JSON.stringify({ value: String(n), precision: 20 })
const big = (v: unknown): bigint => BigInt(String(v ?? "0").split(".")[0])
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(big(v))
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const date = (v: unknown) => new Date(v as string)
const dateOrNull = (v: unknown) => (v ? new Date(v as string) : null)

const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new GovernanceError(
    "write_forbidden",
    403,
    "governance rows are written only through the governance service"
  )
}

const expiredGuard = (r: ApprovalRow | "expired"): ApprovalRow => {
  if (r === "expired")
    throw conflict("approval_expired", "the approval has expired")
  return r
}

const toApproval = (r: Record<string, any>, now: Date): ApprovalRow => {
  const expires_at = date(r.expires_at)
  return {
    id: r.id,
    action: r.action,
    effect_mode: r.effect_mode,
    actor_type: r.actor_type,
    actor_id: r.actor_id,
    store_id: r.store_id ?? null,
    resource: { type: r.resource_type, id: r.resource_id },
    params_hash: r.params_hash,
    params: json(r.params_view) ?? {},
    amount_minor: num(r.amount_minor),
    currency: r.currency ?? null,
    reason_code: r.reason_code,
    // Redacted again on read, for rows stored before SEC-0915-16.
    evidence: redactParams(json(r.evidence) ?? {}),
    expires_at,
    decision: effectiveDecision(r.decision, expires_at, now),
    decided_by: r.decided_by ?? null,
    decided_at: dateOrNull(r.decided_at),
    decision_reason_code: r.decision_reason_code ?? null,
    consumed_at: dateOrNull(r.consumed_at),
    consumed_by_key: r.consumed_by_key ?? null,
    created_at: date(r.created_at),
  }
}
const toCritical = (a: ApprovalRow): CriticalChangeRow => {
  const kind = criticalKindOf(a.action) as CriticalKind
  return {
    ...a,
    kind,
    phrase: CRITICAL_PHRASES[kind],
    confirm_after: new Date(a.created_at.getTime() + CRITICAL_DELAY_MS),
  }
}
const toReservation = (r: Record<string, any>): ReservationRow => ({
  id: r.id,
  account_id: r.account_id,
  idempotency_key: r.idempotency_key,
  amount_minor: num(r.amount_minor) as number,
  currency: r.currency,
  state: r.state,
  action: r.action,
  store_id: r.store_id ?? null,
  overrun_at: dateOrNull(r.overrun_at),
  created_at: date(r.created_at),
  updated_at: date(r.updated_at),
})
const toSetting = (r: Record<string, any>): AutonomyRow => ({
  id: r.id,
  action: r.action,
  agent_id: r.agent_id ?? null,
  store_id: r.store_id ?? null,
  market: r.market ?? null,
  supplier_id: r.supplier_id ?? null,
  risk: r.risk ?? null,
  level: Number(r.level) as AutonomyRow["level"],
  max_amount_minor: num(r.max_amount_minor),
  currency: r.currency ?? null,
  decision_ref: r.decision_ref ?? null,
  set_by: r.set_by,
  set_at: date(r.set_at),
})
export type AuditRow = {
  id: string
  source: "pause" | "decision" | "approval" | "ledger" | "store"
  event: string
  action: string
  at: Date
  store_id: string | null
  /** "unknown" for ledger rows, which store only `recorded_by`. */
  actor_type: GovernanceActor["type"] | "unknown"
  actor_id: string
  resource: { type: string; id: string }
  reason_code: string | null
  detail: Record<string, unknown> | null
}

const toAudit = (r: Record<string, any>): AuditRow => {
  const detail = json(r.detail)
  return {
    id: r.id,
    source: r.source,
    event: r.event,
    action: r.action,
    at: date(r.at),
    store_id: r.store_id ?? null,
    actor_type: r.actor_type,
    actor_id: r.actor_id,
    resource: { type: r.resource_type, id: r.resource_id },
    reason_code: r.reason_code ?? null,
    detail: detail == null ? null : redactParams({ reasons: detail }),
  }
}

const toPause = (r: Record<string, any>): PauseRow => ({
  id: r.id,
  scope: r.scope,
  target: r.target ?? null,
  active: r.active === true || r.active === "t",
  reason: r.reason,
  set_by_type: r.set_by_type,
  set_by: r.set_by,
  set_at: date(r.set_at),
})

/**
 * Runtime governance (commerce-operations.md 6.1-6.6). Implements
 * `GovernancePort` and the admin operations behind /admin/ac/governance.
 *
 * - `authorize` runs the pure policy, then in ONE transaction reserves budget
 *   (accounts locked `FOR UPDATE` in id order) and consumes the approval
 *   (conditional update), and stores the allow under the idempotency key.
 *   Deny and require_approval are not stored (6.1).
 * - Approvals, autonomy settings, pause events and limit versions are
 *   append-only or change by conditional update only; the generated CRUD
 *   writers are disabled.
 * - Decision operations check the actor (admin only) as defence in depth;
 *   routes check that the admin is a signed-in user.
 *
 * TRUST BOUNDARY (review M4): the `actor` argument is trusted as given. Only
 * the runtime builds it: admin routes pass the actor from `requireUser`
 * (a signed-in admin user that still exists), jobs and workflow steps pass
 * their own system identity. `setAutonomy`, `setBudgetLimit`, `liftPause`,
 * `decideActionApproval`, `cancelApproval` and `resolveReservation` must
 * never be exposed as tools to runtime agents, and no agent may choose the
 * actor it is called with. Agents reach governance only through
 * `authorize` (as `{type: "agent"}`), `requestApproval` and `setPause`.
 */
class GovernanceModuleService
  extends MedusaService({
    ActionApproval,
    AuthorizationDecision,
    AutonomySetting,
    BudgetAccount,
    BudgetLimit,
    BudgetReservation,
    PauseSwitchEvent,
  })
  implements GovernancePort
{
  protected readonly options_: GovernanceModuleOptions
  protected readonly logger_: Logger | null
  private pauseCache_: { at: number; pauses: ActivePause[] } | null = null

  constructor(
    cradle: Record<string, unknown>,
    options: GovernanceModuleOptions = {}
  ) {
    super(...arguments)
    this.options_ = options ?? {}
    let logger: Logger | null = null
    try {
      logger = (cradle?.logger as Logger) ?? null
    } catch {
      logger = null
    }
    this.logger_ = logger
  }

  // ----- generated writers disabled ------------------------------------------
  createActionApprovals = refuse
  updateActionApprovals = refuse
  deleteActionApprovals = refuse
  softDeleteActionApprovals = refuse
  restoreActionApprovals = refuse
  createAuthorizationDecisions = refuse
  updateAuthorizationDecisions = refuse
  deleteAuthorizationDecisions = refuse
  softDeleteAuthorizationDecisions = refuse
  restoreAuthorizationDecisions = refuse
  createAutonomySettings = refuse
  updateAutonomySettings = refuse
  deleteAutonomySettings = refuse
  softDeleteAutonomySettings = refuse
  restoreAutonomySettings = refuse
  createBudgetAccounts = refuse
  updateBudgetAccounts = refuse
  deleteBudgetAccounts = refuse
  softDeleteBudgetAccounts = refuse
  restoreBudgetAccounts = refuse
  createBudgetLimits = refuse
  updateBudgetLimits = refuse
  deleteBudgetLimits = refuse
  softDeleteBudgetLimits = refuse
  restoreBudgetLimits = refuse
  createBudgetReservations = refuse
  updateBudgetReservations = refuse
  deleteBudgetReservations = refuse
  softDeleteBudgetReservations = refuse
  restoreBudgetReservations = refuse
  createPauseSwitchEvents = refuse
  updatePauseSwitchEvents = refuse
  deletePauseSwitchEvents = refuse
  softDeletePauseSwitchEvents = refuse
  restorePauseSwitchEvents = refuse

  private environment_(): AcEnvironment {
    return this.options_.environment ?? acEnvironment(process.env)
  }

  private pauseCacheMs(): number {
    const v = this.options_.pause_cache_ms ?? 1000
    return Math.min(REAL_MAX, Math.max(0, Number.isFinite(v) ? v : 0))
  }

  private agentActions(actor: GovernanceActor): readonly string[] {
    if (actor.type !== "agent") return []
    const map = this.options_.agent_actions ?? {}
    return Object.prototype.hasOwnProperty.call(map, actor.id)
      ? map[actor.id]
      : []
  }

  // ----- GovernancePort --------------------------------------------------------

  /**
   * 6.1/6.2. Never throws for a bad request: it denies. Database errors
   * propagate, and a caller that gets no `allow` does not act.
   */
  @InjectManager()
  async authorize(
    req: AuthorizeRequest,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Authorization> {
    const prepared = this.prepare(req)
    if ("deny" in prepared) return prepared.deny
    return this.authorize_(
      req,
      prepared.params_hash,
      prepared.request_hash,
      sharedContext
    )
  }

  private prepare(
    req: AuthorizeRequest
  ): { params_hash: string; request_hash: string } | { deny: Authorization } {
    const deny = (reason: string): { deny: Authorization } => ({
      deny: {
        decision: "deny",
        policy_version: POLICY_VERSION,
        reasons: [reason],
      },
    })
    if (
      !req ||
      typeof req !== "object" ||
      typeof req.idempotency_key !== "string"
    ) {
      return deny("invalid_request")
    }
    if (!/^[\x21-\x7e]{1,256}$/.test(req.idempotency_key))
      return deny("invalid_request")
    // Review L8: a malformed actor is a deny, never a thrown 400.
    if (
      !req.actor ||
      !["admin", "system", "agent"].includes(req.actor.type) ||
      typeof req.actor.id !== "string" ||
      !ID.test(req.actor.id)
    ) {
      return deny("invalid_request")
    }
    if (
      !req.resource ||
      typeof req.resource !== "object" ||
      !req.params ||
      typeof req.params !== "object"
    ) {
      return deny("invalid_request")
    }
    try {
      const params_hash = paramsHash({
        action: req.action,
        store_id: req.store_id ?? null,
        resource: req.resource,
        amount_minor: req.amount_minor ?? null,
        currency: req.currency ?? null,
        params: req.params,
      })
      const request_hash = sha256Hex(
        canonicalJson({
          params_hash,
          actor: { type: req.actor?.type ?? null, id: req.actor?.id ?? null },
          effect_mode: req.effect_mode ?? null,
          market: req.market ?? null,
          supplier_id: req.supplier_id ?? null,
          risk: req.risk ?? null,
          approval_id: req.approval_id ?? null,
        })
      )
      return { params_hash, request_hash }
    } catch {
      return deny("invalid_request")
    }
  }

  @InjectTransactionManager()
  protected async authorize_(
    req: AuthorizeRequest,
    params_hash: string,
    request_hash: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Authorization> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const key = req.idempotency_key
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_authz:${key}`,
    ])
    const stored = await sql.execute(
      `select * from "authorization_decision" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (stored[0]) {
      if (stored[0].request_hash !== request_hash) {
        return {
          decision: "deny",
          policy_version: POLICY_VERSION,
          reasons: ["idempotency_conflict"],
        }
      }
      const ids = (json(stored[0].reservation_ids) ?? []) as string[]
      return {
        decision: "allow",
        policy_version: stored[0].policy_version,
        ...(ids[0] ? { reservation_id: ids[0] } : {}),
        ...(stored[0].approval_id
          ? { approval_id: stored[0].approval_id }
          : {}),
      }
    }

    const now = new Date()
    const evaluation = await this.evaluateWith(sql, req, params_hash, now, true)
    if (evaluation.decision === "deny") {
      return {
        decision: "deny",
        policy_version: POLICY_VERSION,
        reasons: evaluation.reasons,
      }
    }
    if (evaluation.decision === "require_approval") {
      const approval = await this.findOrCreatePending(
        sql,
        req,
        params_hash,
        evaluation.reasons,
        now
      )
      return {
        decision: "require_approval",
        policy_version: POLICY_VERSION,
        reasons: evaluation.reasons,
        approval_request_id: approval,
      }
    }

    // step 8: budget
    let reservationIds: string[] = []
    if (evaluation.budget) {
      const reserved = await this.reserve(sql, evaluation.budget, req, now)
      if ("deny" in reserved) {
        return {
          decision: "deny",
          policy_version: POLICY_VERSION,
          reasons: [reserved.deny],
        }
      }
      reservationIds = reserved.ids
    }
    // step 9: consume the approval in the same transaction
    if (
      evaluation.approval &&
      !evaluation.approval.already_consumed_by_this_key
    ) {
      const consumed = await sql.execute(
        `update "action_approval" set "consumed_at" = ?, "consumed_by_key" = ?, "updated_at" = now()
         where "id" = ? and "consumed_at" is null and "consumed_by_key" is null and "decision" = 'approved'
           and "expires_at" > ? and "deleted_at" is null returning "id"`,
        [now, key, evaluation.approval.id, now]
      )
      if (!consumed[0]) {
        // Unreachable while the row lock is held; never allow without it.
        throw conflict(
          "approval_consumed",
          "the approval was used concurrently"
        )
      }
    }
    await sql.execute(
      `insert into "authorization_decision" ("id", "idempotency_key", "request_hash", "action", "actor_type", "actor_id", "store_id", "reasons", "level", "setting_id", "approval_id", "reservation_ids", "policy_version", "decided_at")
       values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?::jsonb, ?, ?)`,
      [
        generateEntityId(undefined, "gdec"),
        key,
        request_hash,
        req.action,
        req.actor.type,
        req.actor.id,
        req.store_id ?? null,
        JSON.stringify(evaluation.reasons),
        evaluation.level,
        evaluation.setting_id,
        evaluation.approval?.id ?? null,
        JSON.stringify(reservationIds),
        POLICY_VERSION,
        now,
      ]
    )
    return {
      decision: "allow",
      policy_version: POLICY_VERSION,
      ...(reservationIds[0] ? { reservation_id: reservationIds[0] } : {}),
      ...(evaluation.approval ? { approval_id: evaluation.approval.id } : {}),
    }
  }

  /** Loads what the pure policy needs and evaluates. `lock` holds the approval row. */
  private async evaluateWith(
    sql: Sql,
    req: AuthorizeRequest,
    params_hash: string,
    now: Date,
    lock: boolean
  ): Promise<Evaluation> {
    const pauses = await this.activePauses(sql)
    const settings =
      typeof req.action === "string"
        ? (
            await sql.execute(
              `select distinct on ("scope_key") * from "autonomy_setting"
               where "action" = ? and "deleted_at" is null
               order by "scope_key", "set_at" desc, "id" desc`,
              [req.action]
            )
          ).map(toSetting)
        : []
    let approval: ApprovalView | null = null
    if (typeof req.approval_id === "string" && ID.test(req.approval_id)) {
      const rows = await sql.execute(
        `select * from "action_approval" where "id" = ? and "deleted_at" is null${lock ? " for update" : ""}`,
        [req.approval_id]
      )
      approval = rows[0] ? toApproval(rows[0], now) : null
    }
    return evaluate({
      request: req,
      now,
      environment: this.environment_(),
      pauses,
      settings,
      agent_actions: req.actor ? this.agentActions(req.actor) : [],
      params_hash,
      approval,
    })
  }

  private async findOrCreatePending(
    sql: Sql,
    req: AuthorizeRequest,
    params_hash: string,
    reasons: string[],
    now: Date
  ): Promise<string> {
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_approval:${params_hash}`,
    ])
    const existing = await sql.execute(
      `select "id" from "action_approval"
       where "params_hash" = ? and "action" = ? and "effect_mode" = ? and "decision" = 'pending'
         and "expires_at" > ? and "deleted_at" is null
       order by "created_at" desc, "id" desc limit 1`,
      [params_hash, req.action, req.effect_mode, now]
    )
    if (existing[0]) return existing[0].id
    const row = await this.insertApproval(
      sql,
      {
        action: req.action,
        effect_mode: req.effect_mode,
        store_id: req.store_id ?? null,
        resource: {
          type: String(req.resource.type),
          id: String(req.resource.id),
        },
        amount_minor: req.amount_minor ?? null,
        currency: req.currency ?? null,
        params: req.params,
        params_hash,
        reason_code: reasons[0] ?? "approval_required",
        evidence: { reasons },
        expires_in_s: 24 * 3600,
      },
      requireActor(req.actor),
      now
    )
    return row.id
  }

  /**
   * Step 8 (6.4): the matching accounts (same category, mode and currency;
   * the store's and the global one), locked in id order; each must hold the
   * amount within its newest limit and current window.
   */
  private async reserve(
    sql: Sql,
    need: BudgetNeed,
    req: AuthorizeRequest,
    now: Date
  ): Promise<{ ids: string[] } | { deny: string }> {
    const accounts = await sql.execute(
      `select * from "budget_account"
       where "category" = ? and "mode" = ? and "currency" = ? and "period_start" <= ? and "deleted_at" is null
         and ("store_id" is null or "store_id" = ?)
       order by "id" for update`,
      [need.category, need.mode, need.currency, now, req.store_id ?? null]
    )
    // Per scope (store / global) and period, the account with the latest start applies.
    const chosen = new Map<string, Record<string, any>>()
    for (const a of accounts) {
      const k = `${a.store_id ?? ""}|${a.period}`
      const prev = chosen.get(k)
      if (!prev || date(a.period_start) > date(prev.period_start))
        chosen.set(k, a)
    }
    const applicable = [...chosen.values()].sort((x, y) =>
      x.id < y.id ? -1 : 1
    )
    if (!applicable.length) return { deny: "budget_missing" }
    for (const a of applicable) {
      const limit = await sql.execute(
        `select "limit_minor" from "budget_limit" where "account_id" = ? and "deleted_at" is null order by "version" desc limit 1`,
        [a.id]
      )
      if (!limit[0]) return { deny: "budget_missing" }
      const spent = await this.spent(sql, a, now)
      if (spent + BigInt(need.amount_minor) > big(limit[0].limit_minor))
        return { deny: "budget_exceeded" }
    }
    const ids: string[] = []
    for (const a of applicable) {
      const id = generateEntityId(undefined, "gbre")
      await sql.execute(
        `insert into "budget_reservation" ("id", "account_id", "idempotency_key", "amount_minor", "raw_amount_minor", "currency", "state", "action", "store_id", "created_at", "updated_at")
         values (?, ?, ?, ?, ?::jsonb, ?, 'reserved', ?, ?, ?, ?)`,
        [
          id,
          a.id,
          req.idempotency_key,
          need.amount_minor,
          raw(need.amount_minor),
          need.currency,
          req.action,
          req.store_id ?? null,
          now,
          now,
        ]
      )
      ids.push(id)
    }
    return { ids }
  }

  private async spent(
    sql: Sql,
    account: Record<string, any>,
    now: Date
  ): Promise<bigint> {
    const from = windowStart(account.period, date(account.period_start), now)
    const rows = await sql.execute(
      `select coalesce(sum("amount_minor"), 0) as "total" from "budget_reservation"
       where "account_id" = ? and "state" in (${SPENT_STATES.map(() => "?").join(", ")})
         and "created_at" >= ? and "deleted_at" is null`,
      [account.id, ...SPENT_STATES, from]
    )
    return big(rows[0]?.total)
  }

  /**
   * GovernancePort.confirm: the 6.1 outcome mapping (see confirmDetailed).
   * Call it on its own, never inside an outer transaction: the overrun event
   * is emitted after this method's own commit, and `overrun_at` on the
   * reservation is the recovery path if the event is lost.
   */
  async confirm(
    ref: { idempotency_key: string },
    outcome: ActionOutcome
  ): Promise<void> {
    await this.confirmDetailed(ref, outcome)
  }

  /**
   * 6.1 outcome mapping. Returns the accounts now over their limit so the
   * calling route or workflow step (app container) opens the `budget_overrun`
   * exception through the ExceptionPort: a module cannot resolve another.
   */
  @InjectManager()
  async confirmDetailed(
    ref: { idempotency_key: string },
    outcome: ActionOutcome,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ConfirmResult> {
    const key = ref?.idempotency_key
    if (typeof key !== "string" || !key)
      throw new GovernanceError(
        "invalid_request",
        400,
        "idempotency_key is required"
      )
    const checked = parseInput(outcomeInput, outcome)
    const result = await this.confirm_(key, checked, sharedContext)
    // After commit: the overrun is stored on the reservation (overrun_at), so
    // a lost event is recoverable from listReservations({overrun: true}).
    await this.emitOverruns(key, result)
    return result
  }

  /**
   * Review M1: one `ac.governance.budget_overrun` event per overrun
   * reservation (contract 2.4) for a subscriber in the app container to open
   * the `budget_overrun` exception through ExceptionPort.
   */
  private async emitOverruns(
    key: string,
    result: ConfirmResult
  ): Promise<void> {
    if (!result.budget_overrun.length) return
    const bus = (this as unknown as { eventBusModuleService_?: EventBus })
      .eventBusModuleService_
    if (!bus) return
    const events = result.budget_overrun.map((o) => {
      const event_id = generateEntityId(undefined, "gevt")
      const event: AcEvent = {
        event_id,
        type: BUDGET_OVERRUN_EVENT,
        version: 1,
        occurred_at: new Date().toISOString(),
        source: GOVERNANCE_SOURCE,
        store_id: o.store_id,
        correlation_id: key,
        idempotency_key: `overrun:${o.reservation_id}`,
        entity: { account_id: o.account_id, reservation_id: o.reservation_id },
        payload: {
          currency: o.currency,
          limit_minor: o.limit_minor,
          spent_minor: o.spent_minor,
        },
      }
      assertEventSafe(event)
      return { name: BUDGET_OVERRUN_EVENT, data: event }
    })
    try {
      await bus.emit(events)
    } catch {
      // The overrun is already committed on the reservation (overrun_at);
      // GET /reservations?overrun=true recovers it.
      this.logger_?.warn(
        `governance: could not emit ${BUDGET_OVERRUN_EVENT} for ${events.length} reservation(s); recover via reservations with overrun_at`
      )
    }
  }

  @InjectTransactionManager()
  protected async confirm_(
    key: string,
    outcome: ActionOutcome,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ConfirmResult> {
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_authz:${key}`,
    ])
    const stored = await sql.execute(
      `select * from "authorization_decision" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (!stored[0]) throw notFound("authorization")
    const ids = (json(stored[0].reservation_ids) ?? []) as string[]
    const overrun: ConfirmResult["budget_overrun"] = []
    if (!ids.length) return { budget_overrun: overrun }
    // Lock the accounts first (same order as reserve), then the reservations.
    const accounts = await sql.execute(
      `select * from "budget_account" where "id" in (select "account_id" from "budget_reservation" where "id" in (${ids.map(() => "?").join(", ")})) order by "id" for update`,
      ids
    )
    const rows = await sql.execute(
      `select * from "budget_reservation" where "id" in (${ids.map(() => "?").join(", ")}) order by "id" for update`,
      ids
    )
    const now = new Date()
    for (const row of rows.map(toReservation)) {
      const next = nextReservation(row, outcome)
      if (next === "conflict") {
        throw conflict(
          "confirm_conflict",
          `reservation is ${row.state}; only an admin can resolve it`
        )
      }
      if (next === "noop") continue
      await sql.execute(
        `update "budget_reservation" set "state" = ?, "amount_minor" = ?, "raw_amount_minor" = ?::jsonb, "updated_at" = ? where "id" = ?`,
        [next.state, next.amount_minor, raw(next.amount_minor), now, row.id]
      )
      if (next.amount_minor > row.amount_minor) {
        const account = accounts.find((a) => a.id === row.account_id)
        const limit = await sql.execute(
          `select "limit_minor" from "budget_limit" where "account_id" = ? and "deleted_at" is null order by "version" desc limit 1`,
          [row.account_id]
        )
        if (
          account &&
          limit[0] &&
          (await this.spent(sql, account, now)) > big(limit[0].limit_minor)
        ) {
          await sql.execute(
            `update "budget_reservation" set "overrun_at" = ? where "id" = ?`,
            [now, row.id]
          )
          overrun.push({
            account_id: row.account_id,
            reservation_id: row.id,
            store_id: row.store_id,
            currency: row.currency,
            limit_minor: Number(big(limit[0].limit_minor)),
            spent_minor: Number(await this.spent(sql, account, now)),
          })
        }
      }
    }
    return { budget_overrun: overrun }
  }

  async isPaused(scope: PauseScope): Promise<boolean> {
    if (!scope || typeof scope.action !== "string") return true
    const pauses = await this.cachedPauses()
    return isPausedBy(pauses, scope)
  }

  // ----- pauses ----------------------------------------------------------------

  @InjectTransactionManager()
  protected async cachedPauses(
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ActivePause[]> {
    const ttl = this.pauseCacheMs()
    const hit = this.pauseCache_
    if (hit && ttl > 0 && Date.now() - hit.at < ttl) return hit.pauses
    const sql = sharedContext.transactionManager as unknown as Sql
    return this.loadPauses(sql)
  }

  private async activePauses(sql: Sql): Promise<ActivePause[]> {
    const ttl = this.pauseCacheMs()
    const hit = this.pauseCache_
    if (hit && ttl > 0 && Date.now() - hit.at < ttl) return hit.pauses
    return this.loadPauses(sql)
  }

  private async loadPauses(sql: Sql): Promise<ActivePause[]> {
    const rows = await sql.execute(
      `select distinct on ("scope_key") "scope", "target", "active" from "pause_switch_event"
       where "deleted_at" is null order by "scope_key", "set_at" desc, "id" desc`
    )
    const pauses = rows
      .map(toPause)
      .filter((p) => p.active)
      .map((p) => ({ scope: p.scope, target: p.target }))
    this.pauseCache_ = { at: Date.now(), pauses }
    return pauses
  }

  /** Any actor may pause (stopping is always allowed, 6.5). */
  @InjectManager()
  async setPause(
    input: PauseInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PauseRow> {
    const a = requireActor(actor)
    const p = parseInput(pauseInput, input)
    return this.writePause_(
      p.scope,
      p.target ?? null,
      true,
      p.reason,
      a,
      sharedContext
    )
  }

  /** Only an admin user lifts a pause (6.5). */
  @InjectManager()
  async liftPause(
    input: PauseInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PauseRow> {
    const a = requireAdmin(actor)
    const p = parseInput(pauseInput, input)
    return this.writePause_(
      p.scope,
      p.target ?? null,
      false,
      p.reason,
      a,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async writePause_(
    scope: PauseScopeKind,
    target: string | null,
    active: boolean,
    reason: string,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PauseRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const scope_key = pauseScopeKey(scope, target)
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_pause:${scope_key}`,
    ])
    const rows = await sql.execute(
      `insert into "pause_switch_event" ("id", "scope_key", "scope", "target", "active", "reason", "set_by_type", "set_by", "set_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, greatest(clock_timestamp(), coalesce((select max("set_at") from "pause_switch_event" where "scope_key" = ?), '-infinity'::timestamptz) + interval '1 millisecond'))
       returning *`,
      [
        generateEntityId(undefined, "gpse"),
        scope_key,
        scope,
        target,
        active,
        reason,
        actor.type,
        actor.id,
        scope_key,
      ]
    )
    this.pauseCache_ = null
    return toPause(rows[0])
  }

  /** Current state per (scope, target), and optionally the full history. */
  @InjectManager()
  async listPauses(
    filter: {
      active_only?: boolean
      history?: boolean
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ current: PauseRow[]; history?: PauseRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const current = (
      await sql.execute(
        `select distinct on ("scope_key") * from "pause_switch_event" where "deleted_at" is null
         order by "scope_key", "set_at" desc, "id" desc`
      )
    )
      .map(toPause)
      .filter((p) => !filter.active_only || p.active)
    if (!filter.history) return { current }
    const history = (
      await sql.execute(
        `select * from "pause_switch_event" where "deleted_at" is null order by "set_at" desc, "id" desc limit ? offset ?`,
        [filter.limit ?? 50, filter.offset ?? 0]
      )
    ).map(toPause)
    return { current, history }
  }

  /**
   * Read-only audit trail (AG-015-33): pause switches, stored allow
   * decisions and approval requests / decisions in one newest-first list.
   * Only ids, actors, actions and reason codes; approval params and evidence
   * are never selected, and stored decision reasons pass through the
   * redaction rule. `store_id` is required: null reads the global scope.
   */
  @InjectManager()
  async listAuditLog(
    filter: {
      store_id: string | null
      actor_id?: string
      actor_type?: "admin" | "system" | "agent"
      action?: string
      from?: Date
      to?: Date
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AuditRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where: string[] = []
    const params: unknown[] = []
    where.push(
      filter.store_id === null ? `"store_id" is null` : `"store_id" = ?`
    )
    if (filter.store_id !== null) params.push(filter.store_id)
    if (filter.actor_id) {
      where.push(`"actor_id" = ?`)
      params.push(filter.actor_id)
    }
    if (filter.actor_type) {
      where.push(`"actor_type" = ?`)
      params.push(filter.actor_type)
    }
    if (filter.action) {
      where.push(`("action" = ? or "event" = ?)`)
      params.push(filter.action, filter.action)
    }
    if (filter.from) {
      where.push(`"at" >= ?`)
      params.push(filter.from)
    }
    if (filter.to) {
      where.push(`"at" <= ?`)
      params.push(filter.to)
    }
    const rows = await sql.execute(
      `select * from (
         select "id", 'pause' as "source", 'pause.' || case when "active" then 'set' else 'lifted' end as "event",
           "scope_key" as "action", "set_at" as "at",
           case when "scope" = 'store' then "target" else null end as "store_id",
           "set_by_type" as "actor_type", "set_by" as "actor_id",
           'pause_switch' as "resource_type", "scope_key" as "resource_id",
           "reason" as "reason_code", null::jsonb as "detail"
         from "pause_switch_event" where "deleted_at" is null
         union all
         select "id", 'decision', 'authorization.allow', "action", "decided_at", "store_id",
           "actor_type", "actor_id", 'authorization_decision', "id", null, "reasons"::jsonb
         from "authorization_decision" where "deleted_at" is null
         union all
         select "id" || ':requested', 'approval', 'approval.requested', "action", "created_at", "store_id",
           "actor_type", "actor_id", "resource_type", "resource_id", "reason_code", null
         from "action_approval" where "deleted_at" is null
         union all
         select "id" || ':decided', 'approval', 'approval.' || "decision", "action", "decided_at", "store_id",
           'admin', "decided_by", "resource_type", "resource_id", "decision_reason_code", null
         from "action_approval"
         where "deleted_at" is null and "decided_at" is not null and "decided_by" is not null
       ) "audit" where ${where.join(" and ")}
       order by "at" desc, "id" desc limit ? offset ?`,
      [...params, filter.limit ?? 50, filter.offset ?? 0]
    )
    return rows.map(toAudit)
  }

  // ----- dry run ---------------------------------------------------------------

  /** POST /evaluate: the policy result without any write or lock (6.2). */
  @InjectManager()
  async evaluateDryRun(
    req: AuthorizeRequest,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DryRun> {
    const prepared = this.prepare(req)
    const base = {
      policy_version: POLICY_VERSION,
      level: null,
      setting_id: null,
      budget: null,
    }
    if ("deny" in prepared) {
      return {
        ...base,
        decision: "deny",
        reasons: (prepared.deny as { reasons: string[] }).reasons,
      }
    }
    const sql = sharedContext.manager as unknown as Sql
    const now = new Date()
    const e = await this.evaluateWith(
      sql,
      req,
      prepared.params_hash,
      now,
      false
    )
    if (e.decision !== "allow") {
      return {
        ...base,
        decision: e.decision,
        reasons: e.reasons,
        level: e.level,
        setting_id: e.setting_id,
      }
    }
    return {
      ...base,
      decision: "allow",
      reasons: e.reasons,
      level: e.level,
      setting_id: e.setting_id,
      budget: e.budget,
    }
  }

  // ----- approvals -------------------------------------------------------------

  /** A system, agent or admin actor asks for an approval (6.3). */
  @InjectManager()
  async requestApproval(
    input: ApprovalRequestInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    const a = requireActor(actor)
    const v = parseInput(approvalRequestInput, input)
    if (!lookupAction(v.action))
      throw new GovernanceError(
        "unknown_action",
        400,
        "action is not in the catalogue"
      )
    if (
      ((v.amount_minor ?? null) === null) !==
      ((v.currency ?? null) === null)
    ) {
      throw new GovernanceError(
        "invalid_request",
        400,
        "amount_minor and currency go together"
      )
    }
    let params_hash: string
    try {
      params_hash = paramsHash({ ...v, store_id: v.store_id ?? null })
      canonicalJson(v.evidence)
    } catch (e) {
      if (e instanceof GovernanceError) throw e
      throw new GovernanceError(
        "invalid_params",
        400,
        "params are not canonical JSON"
      )
    }
    const sql = sharedContext.manager as unknown as Sql
    return this.insertApproval(
      sql,
      { ...v, store_id: v.store_id ?? null, params_hash },
      a,
      new Date()
    )
  }

  private async insertApproval(
    sql: Sql,
    v: {
      action: string
      effect_mode: "live" | "simulation"
      store_id: string | null
      resource: { type: string; id: string }
      amount_minor?: number | null
      currency?: string | null
      params: Record<string, unknown>
      params_hash: string
      reason_code: string
      evidence: Record<string, unknown>
      expires_in_s: number
    },
    actor: GovernanceActor,
    now: Date
  ): Promise<ApprovalRow> {
    const rows = await sql.execute(
      `insert into "action_approval" ("id", "action", "effect_mode", "actor_type", "actor_id", "store_id", "resource_type", "resource_id", "params_hash", "params_view", "amount_minor", "raw_amount_minor", "currency", "reason_code", "evidence", "expires_at", "decision", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, ?, ?, ?::jsonb, ?, 'pending', ?, ?) returning *`,
      [
        generateEntityId(undefined, "gapr"),
        v.action,
        v.effect_mode,
        actor.type,
        actor.id,
        v.store_id,
        v.resource.type,
        v.resource.id,
        v.params_hash,
        // Canonical (sorted keys), then redacted for display.
        JSON.stringify(redactParams(JSON.parse(canonicalJson(v.params)))),
        v.amount_minor ?? null,
        raw(v.amount_minor ?? null),
        v.currency ?? null,
        v.reason_code,
        // Review SEC-0915-16: evidence is display data only, never hashed.
        JSON.stringify(redactParams(JSON.parse(canonicalJson(v.evidence)))),
        new Date(now.getTime() + v.expires_in_s * 1000),
        now,
        now,
      ]
    )
    return toApproval(rows[0], now)
  }

  @InjectManager()
  async listApprovals(
    filter: {
      store_id?: string | null
      decision?: ApprovalView["decision"]
      action?: string
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where: string[] = [`"deleted_at" is null`]
    const params: unknown[] = []
    const now = new Date()
    if (filter.store_id !== undefined) {
      where.push(
        filter.store_id === null ? `"store_id" is null` : `"store_id" = ?`
      )
      if (filter.store_id !== null) params.push(filter.store_id)
    }
    if (filter.action) {
      where.push(`"action" = ?`)
      params.push(filter.action)
    }
    if (filter.decision === "expired") {
      where.push(
        `("decision" = 'expired' or ("decision" = 'pending' and "expires_at" <= ?))`
      )
      params.push(now)
    } else if (filter.decision === "pending") {
      where.push(`"decision" = 'pending' and "expires_at" > ?`)
      params.push(now)
    } else if (filter.decision) {
      where.push(`"decision" = ?`)
      params.push(filter.decision)
    }
    const rows = await sql.execute(
      `select * from "action_approval" where ${where.join(" and ")} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, filter.limit ?? 50, filter.offset ?? 0]
    )
    return rows.map((r) => toApproval(r, now))
  }

  /** One approval; with a store scope, an approval of another store is 404. */
  @InjectManager()
  async getApproval(
    id: string,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "action_approval" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (
      !rows[0] ||
      (scope.store_id !== undefined &&
        (rows[0].store_id ?? null) !== scope.store_id)
    ) {
      throw notFound("approval")
    }
    return toApproval(rows[0], new Date())
  }

  /** Admin user decides a pending, unexpired approval (6.3). */
  @InjectManager()
  async decideActionApproval(
    id: string,
    input: { decision: string; reason_code: string },
    actor: GovernanceActor,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    const a = requireAdmin(actor)
    const v = parseInput(decideInput, input)
    return expiredGuard(
      await this.decide_(
        id,
        v.decision,
        v.reason_code,
        a,
        scope,
        {},
        sharedContext
      )
    )
  }

  /**
   * B168-04b (lead DEC): the requesting admin approves their own request
   * only through this path, after the cooling-off period. The route has
   * already checked the password again (step-up). The decision is stored
   * with reason `self_confirmed`, which the normal decide path may not use.
   */
  @InjectManager()
  async selfConfirmApproval(
    id: string,
    actor: GovernanceActor,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    const a = requireAdmin(actor)
    return expiredGuard(
      await this.decide_(
        id,
        "approved",
        SELF_CONFIRMED,
        a,
        scope,
        { selfConfirm: true },
        sharedContext
      )
    )
  }

  /** The requester (same actor) or an admin cancels a pending approval. */
  @InjectManager()
  async cancelApproval(
    id: string,
    actor: GovernanceActor,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    const a = requireActor(actor)
    return expiredGuard(
      await this.decide_(
        id,
        "cancelled",
        actor.type === "admin"
          ? "cancelled_by_admin"
          : "cancelled_by_requester",
        a,
        scope,
        {},
        sharedContext
      )
    )
  }

  @InjectTransactionManager()
  protected async decide_(
    id: string,
    decision: "approved" | "rejected" | "revision_requested" | "cancelled",
    reason_code: string,
    actor: GovernanceActor,
    scope: { store_id?: string | null },
    opts: { selfConfirm?: boolean },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow | "expired"> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const now = new Date()
    if (!opts.selfConfirm && reason_code === SELF_CONFIRMED) {
      throw new GovernanceError(
        "reserved_reason_code",
        400,
        "self_confirmed is set only by the self-confirm path"
      )
    }
    const found = await sql.execute(
      `select * from "action_approval" where "id" = ? and "deleted_at" is null for update`,
      [id]
    )
    const row = found[0]
    if (
      !row ||
      (scope.store_id !== undefined &&
        (row.store_id ?? null) !== scope.store_id)
    ) {
      throw notFound("approval")
    }
    if (
      decision === "cancelled" &&
      actor.type !== "admin" &&
      !(row.actor_type === actor.type && row.actor_id === actor.id)
    ) {
      throw forbidden("only the requester or an admin user may cancel")
    }
    // B168-04b: a critical change is confirmed only with its phrase after
    // the delay (confirmCriticalChange); it may still be cancelled.
    if (decision !== "cancelled" && isCriticalAction(row.action)) {
      throw conflict(
        "critical_change_needs_confirm",
        "confirm this change with its phrase on the confirm-change route"
      )
    }
    const own = row.actor_type === "admin" && row.actor_id === actor.id
    if (opts.selfConfirm && !own) {
      throw new GovernanceError(
        "not_own_request",
        403,
        "self-confirm is only for an approval the admin requested"
      )
    }
    // Review SEC-0915-01: an admin user never decides their own request in
    // one step; B168-04b self-confirm (cooling-off plus step-up) is the only
    // way for a single owner.
    if (decision !== "cancelled" && own && !opts.selfConfirm) {
      throw new GovernanceError(
        "self_approval_forbidden",
        403,
        "an admin user may not decide an approval they requested; self-confirm it after the cooling-off period"
      )
    }
    const current = effectiveDecision(row.decision, date(row.expires_at), now)
    if (current === "expired") {
      if (row.decision === "pending") {
        await sql.execute(
          `update "action_approval" set "decision" = 'expired', "updated_at" = now() where "id" = ?`,
          [id]
        )
      }
      // Thrown by the caller after commit, so the expiry is kept.
      return "expired"
    }
    // Review L7: an admin may also withdraw an approved, unconsumed approval.
    const adminWithdraw =
      decision === "cancelled" &&
      actor.type === "admin" &&
      current === "approved" &&
      !row.consumed_at &&
      !row.consumed_by_key
    if (current !== "pending" && !adminWithdraw)
      throw conflict("approval_already_decided", `the approval is ${current}`)
    if (opts.selfConfirm) {
      const until = coolingUntil(date(row.created_at))
      if (now < until)
        throw conflict(
          "cooling_off_active",
          `self-confirm is possible from ${until.toISOString()}`
        )
    }
    const rows = await sql.execute(
      `update "action_approval" set "decision" = ?, "decided_by" = ?, "decided_at" = ?, "decision_reason_code" = ?, "updated_at" = ?
       where "id" = ? and "decision" = ? and "consumed_at" is null returning *`,
      [decision, actor.id, now, reason_code, now, id, row.decision]
    )
    return toApproval(rows[0], now)
  }

  /** Marks pending approvals past expiry as expired; returns how many. */
  @InjectManager()
  async expireApprovals(
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "action_approval" set "decision" = 'expired', "updated_at" = now()
       where "decision" = 'pending' and "expires_at" <= ? and "deleted_at" is null returning "id"`,
      [new Date()]
    )
    return rows.length
  }

  // ----- budgets ---------------------------------------------------------------

  /**
   * New limit version (6.4), admin user only, under the account's row lock.
   * Creates the account on first use.
   */
  @InjectManager()
  async setBudgetLimit(
    input: BudgetLimitInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<BudgetRow> {
    const a = requireAdmin(actor)
    const v = parseInput(budgetLimitInput, input)
    return this.setBudgetLimit_(v, a, sharedContext)
  }

  @InjectTransactionManager()
  protected async setBudgetLimit_(
    v: ReturnType<typeof budgetLimitInput.parse>,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<BudgetRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const period_start = new Date(v.period_start)
    const key = accountKey({ ...v, period_start })
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_account:${key}`,
    ])
    const existing = await sql.execute(
      `select "id" from "budget_account" where "account_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (!existing[0] && v.mode === "real") {
      // Review L11: a new real account that allows spending is an owner decision.
      if (v.limit_minor > 0 && !v.decision_ref) {
        throw new GovernanceError(
          "decision_ref_required",
          400,
          "a new real budget account above 0 needs an owner decision_ref"
        )
      }
      // A later period_start replaces an earlier account as the applicable one.
      const earlier = await sql.execute(
        `select "id" from "budget_account" where "category" = ? and "mode" = 'real' and "currency" = ? and "period" = ?
           and "store_id" is not distinct from ? and "period_start" < ? and "deleted_at" is null`,
        [v.category, v.currency, v.period, v.store_id ?? null, period_start]
      )
      if (earlier.length) {
        this.logger_?.warn(
          `governance: new real budget account for ${v.category}/${v.currency}/${v.period} (store ${v.store_id ?? "global"}) starts ${period_start.toISOString()} and supersedes ${earlier.length} earlier account(s) from then on; set by ${actor.id}`
        )
      }
    }
    await sql.execute(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency")
       values (?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing`,
      [
        generateEntityId(undefined, "gbac"),
        key,
        v.category,
        v.mode,
        v.store_id ?? null,
        v.period,
        period_start,
        v.currency,
      ]
    )
    const account = (
      await sql.execute(
        `select * from "budget_account" where "account_key" = ? and "deleted_at" is null for update`,
        [key]
      )
    )[0]
    if (existing[0] && account.mode === "real" && !v.decision_ref) {
      // Re-review: raising an existing real limit is an owner decision too;
      // lowering or keeping it is not.
      const current = await sql.execute(
        `select "limit_minor" from "budget_limit" where "account_id" = ? and "deleted_at" is null order by "version" desc limit 1`,
        [account.id]
      )
      const before = current[0] ? big(current[0].limit_minor) : 0n
      if (BigInt(v.limit_minor) > before) {
        throw new GovernanceError(
          "decision_ref_required",
          400,
          "raising a real budget limit needs an owner decision_ref"
        )
      }
    }
    const next = await sql.execute(
      `select coalesce(max("version"), 0) + 1 as "v" from "budget_limit" where "account_id" = ?`,
      [account.id]
    )
    await sql.execute(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref")
       values (?, ?, ?, ?::jsonb, ?, ?, ?, ?)`,
      [
        generateEntityId(undefined, "gbli"),
        account.id,
        v.limit_minor,
        raw(v.limit_minor),
        Number(next[0].v),
        actor.id,
        new Date(),
        v.decision_ref ?? null,
      ]
    )
    return this.budgetRow(sql, account, new Date())
  }

  private async budgetRow(
    sql: Sql,
    a: Record<string, any>,
    now: Date
  ): Promise<BudgetRow> {
    const limit = await sql.execute(
      `select "limit_minor", "version" from "budget_limit" where "account_id" = ? and "deleted_at" is null order by "version" desc limit 1`,
      [a.id]
    )
    return {
      id: a.id,
      category: a.category,
      mode: a.mode,
      store_id: a.store_id ?? null,
      period: a.period,
      period_start: date(a.period_start),
      currency: a.currency,
      limit_minor: limit[0] ? num(limit[0].limit_minor) : null,
      limit_version: limit[0] ? Number(limit[0].version) : null,
      spent_minor: Number(await this.spent(sql, a, now)),
      window_start: windowStart(a.period, date(a.period_start), now),
    }
  }

  @InjectManager()
  async listBudgets(
    filter: {
      category?: string
      mode?: string
      store_id?: string | null
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<BudgetRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"deleted_at" is null`]
    const params: unknown[] = []
    for (const k of ["category", "mode"] as const) {
      if (filter[k]) {
        where.push(`"${k}" = ?`)
        params.push(filter[k])
      }
    }
    if (filter.store_id !== undefined) {
      where.push(
        filter.store_id === null ? `"store_id" is null` : `"store_id" = ?`
      )
      if (filter.store_id !== null) params.push(filter.store_id)
    }
    const rows = await sql.execute(
      `select * from "budget_account" where ${where.join(" and ")} order by "category", "mode", "id" limit ? offset ?`,
      [...params, filter.limit ?? 50, filter.offset ?? 0]
    )
    const now = new Date()
    const out: BudgetRow[] = []
    for (const r of rows) out.push(await this.budgetRow(sql, r, now))
    return out
  }

  @InjectManager()
  async getBudget(
    id: string,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    BudgetRow & {
      limits: {
        version: number
        limit_minor: number
        set_by: string
        set_at: Date
        decision_ref: string | null
      }[]
    }
  > {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "budget_account" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (
      !rows[0] ||
      (scope.store_id !== undefined &&
        (rows[0].store_id ?? null) !== scope.store_id)
    ) {
      throw notFound("budget")
    }
    const limits = await sql.execute(
      `select * from "budget_limit" where "account_id" = ? and "deleted_at" is null order by "version" desc`,
      [id]
    )
    return {
      ...(await this.budgetRow(sql, rows[0], new Date())),
      limits: limits.map((l) => ({
        version: Number(l.version),
        limit_minor: num(l.limit_minor) as number,
        set_by: l.set_by,
        set_at: date(l.set_at),
        decision_ref: l.decision_ref ?? null,
      })),
    }
  }

  @InjectManager()
  async listReservations(
    filter: {
      account_id?: string
      overrun?: boolean
      state?: ReservationState
      store_id?: string | null
      idempotency_key?: string
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReservationRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"deleted_at" is null`]
    const params: unknown[] = []
    for (const k of ["account_id", "state", "idempotency_key"] as const) {
      if (filter[k]) {
        where.push(`"${k}" = ?`)
        params.push(filter[k])
      }
    }
    if (filter.overrun) where.push(`"overrun_at" is not null`)
    if (filter.store_id !== undefined) {
      where.push(
        filter.store_id === null ? `"store_id" is null` : `"store_id" = ?`
      )
      if (filter.store_id !== null) params.push(filter.store_id)
    }
    const rows = await sql.execute(
      `select * from "budget_reservation" where ${where.join(" and ")} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, filter.limit ?? 50, filter.offset ?? 0]
    )
    return rows.map(toReservation)
  }

  /** Admin resolves an uncertain or committed reservation (6.1). */
  @InjectManager()
  async resolveReservation(
    id: string,
    input: { state: "confirmed" | "released"; amount_minor?: number },
    actor: GovernanceActor,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReservationRow[]> {
    requireAdmin(actor)
    if (input?.state !== "confirmed" && input?.state !== "released") {
      throw new GovernanceError(
        "invalid_request",
        400,
        "state must be confirmed or released"
      )
    }
    if (
      input.amount_minor !== undefined &&
      (!Number.isSafeInteger(input.amount_minor) || input.amount_minor < 0)
    ) {
      throw new GovernanceError(
        "invalid_request",
        400,
        "amount_minor must be a non-negative safe integer"
      )
    }
    return this.resolveReservation_(id, input, scope, sharedContext)
  }

  /**
   * Review L6: settles every reservation of the same authorization (the store
   * and global twins) together, accounts locked in id order like reserve.
   */
  @InjectTransactionManager()
  protected async resolveReservation_(
    id: string,
    input: { state: "confirmed" | "released"; amount_minor?: number },
    scope: { store_id?: string | null },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReservationRow[]> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const found = await sql.execute(
      `select * from "budget_reservation" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (
      !found[0] ||
      (scope.store_id !== undefined &&
        (found[0].store_id ?? null) !== scope.store_id)
    ) {
      throw notFound("reservation")
    }
    const key = found[0].idempotency_key
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_authz:${key}`,
    ])
    await sql.execute(
      `select 1 from "budget_account" where "id" in (select "account_id" from "budget_reservation" where "idempotency_key" = ? and "deleted_at" is null) order by "id" for update`,
      [key]
    )
    const rows = (
      await sql.execute(
        `select * from "budget_reservation" where "idempotency_key" = ? and "deleted_at" is null order by "id" for update`,
        [key]
      )
    ).map(toReservation)
    for (const row of rows) {
      if (row.state !== "uncertain" && row.state !== "committed") {
        throw conflict("reservation_not_open", `reservation is ${row.state}`)
      }
    }
    const out: ReservationRow[] = []
    for (const row of rows) {
      const amount = input.amount_minor ?? row.amount_minor
      const updated = await sql.execute(
        `update "budget_reservation" set "state" = ?, "amount_minor" = ?, "raw_amount_minor" = ?::jsonb, "updated_at" = now() where "id" = ? returning *`,
        [input.state, amount, raw(amount), row.id]
      )
      out.push(toReservation(updated[0]))
    }
    return out
  }

  // ----- critical changes (B168-04b) -------------------------------------------

  /**
   * Governance changes and budget raises never apply in the click that asks
   * for them (lead DEC): this stores a pending change bound to the exact
   * params (SHA-256), to be confirmed by the same admin with a typed phrase
   * no earlier than 15 minutes later. Params are validated now, so a bad
   * request fails at once, not after the delay. The live-mode flip is a
   * deployment setting (env), not an API action, so it has no request here.
   */
  @InjectManager()
  async requestCriticalChange(
    kind: CriticalKind,
    params: Record<string, unknown>,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CriticalChangeRow> {
    const a = requireAdmin(actor)
    let store_id: string | null = null
    let amount: { amount_minor: number; currency: string } | null = null
    if (kind === "governance_change") {
      store_id = parseInput(autonomyInput, params).store_id ?? null
    } else if (kind === "budget_raise") {
      const v = parseInput(budgetLimitInput, params)
      store_id = v.store_id ?? null
      amount = { amount_minor: v.limit_minor, currency: v.currency }
    } else {
      throw new GovernanceError(
        "unsupported_change",
        400,
        "this change is made through deployment settings, not the API"
      )
    }
    const canonical = canonicalJson(params)
    // The stored copy must be the full params: it is what is applied later.
    if (canonicalJson(redactParams(JSON.parse(canonical))) !== canonical) {
      throw new GovernanceError(
        "invalid_params",
        400,
        "params hold text that cannot be stored for a delayed change"
      )
    }
    const params_hash = sha256Hex(canonical)
    const sql = sharedContext.manager as unknown as Sql
    const now = new Date()
    const row = await this.insertApproval(
      sql,
      {
        action: criticalAction(kind),
        effect_mode: "live",
        store_id,
        resource: { type: kind, id: params_hash.slice(0, 32) },
        amount_minor: amount?.amount_minor ?? null,
        currency: amount?.currency ?? null,
        params: JSON.parse(canonical),
        params_hash,
        reason_code: "critical_change",
        evidence: {},
        expires_in_s: CRITICAL_TTL_S,
      },
      a,
      now
    )
    return toCritical(row)
  }

  /**
   * Applies a pending critical change: only the admin who asked, only with
   * the exact phrase, only 15 minutes or more after the request, once. The
   * route checks the password again first (step-up). The change and its
   * consumption commit in one transaction.
   */
  @InjectManager()
  async confirmCriticalChange(
    id: string,
    input: { phrase: string },
    actor: GovernanceActor,
    scope: { store_id?: string | null } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ change: CriticalChangeRow; result: unknown }> {
    const a = requireAdmin(actor)
    return this.confirmCriticalChange_(id, input, a, scope, sharedContext)
  }

  @InjectTransactionManager()
  protected async confirmCriticalChange_(
    id: string,
    input: { phrase: string },
    a: GovernanceActor,
    scope: { store_id?: string | null },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ change: CriticalChangeRow; result: unknown }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const now = new Date()
    const found = await sql.execute(
      `select * from "action_approval" where "id" = ? and "deleted_at" is null for update`,
      [id]
    )
    const row = found[0]
    if (
      !row ||
      (scope.store_id !== undefined &&
        (row.store_id ?? null) !== scope.store_id)
    ) {
      throw notFound("approval")
    }
    const kind = criticalKindOf(row.action)
    if (!kind)
      throw conflict(
        "not_a_critical_change",
        "this approval is decided on the decide route"
      )
    if (!(row.actor_type === "admin" && row.actor_id === a.id)) {
      throw new GovernanceError(
        "not_own_request",
        403,
        "only the admin who asked for the change confirms it"
      )
    }
    const current = effectiveDecision(row.decision, date(row.expires_at), now)
    if (current !== "pending")
      throw conflict("approval_already_decided", `the change is ${current}`)
    if (input.phrase !== CRITICAL_PHRASES[kind]) {
      throw new GovernanceError(
        "confirmation_phrase_mismatch",
        400,
        "type the confirmation phrase exactly"
      )
    }
    const after = new Date(date(row.created_at).getTime() + CRITICAL_DELAY_MS)
    if (now < after)
      throw conflict(
        "cooling_off_active",
        `this change can be confirmed from ${after.toISOString()}`
      )
    const params = json(row.params_view) ?? {}
    if (sha256Hex(canonicalJson(params)) !== row.params_hash)
      throw conflict("change_mismatch", "the stored change does not match")
    const updated = await sql.execute(
      `update "action_approval" set "decision" = 'approved', "decided_by" = ?, "decided_at" = ?, "decision_reason_code" = ?, "consumed_at" = ?, "consumed_by_key" = ?, "updated_at" = ?
       where "id" = ? and "decision" = 'pending' and "consumed_at" is null returning *`,
      [a.id, now, SELF_CONFIRMED, now, `critical:${id}`, now, id]
    )
    if (!updated[0])
      throw conflict("approval_already_decided", "the change was decided")
    const result =
      kind === "governance_change"
        ? await this.setAutonomy_(
            parseInput(autonomyInput, params),
            a,
            sharedContext
          )
        : await this.setBudgetLimit_(
            parseInput(budgetLimitInput, params),
            a,
            sharedContext
          )
    return { change: toCritical(toApproval(updated[0], now)), result }
  }

  // ----- autonomy --------------------------------------------------------------

  @InjectManager()
  async setAutonomy(
    input: AutonomyInput,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AutonomyRow> {
    const a = requireAdmin(actor)
    const v = parseInput(autonomyInput, input)
    return this.setAutonomy_(v, a, sharedContext)
  }

  @InjectTransactionManager()
  protected async setAutonomy_(
    v: ReturnType<typeof autonomyInput.parse>,
    actor: GovernanceActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AutonomyRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const scope_key = autonomyScopeKey(v)
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `gov_autonomy:${scope_key}`,
    ])
    const max = v.max_amount_minor ?? null
    const rows = await sql.execute(
      `insert into "autonomy_setting" ("id", "scope_key", "action", "agent_id", "store_id", "market", "supplier_id", "risk", "level", "max_amount_minor", "raw_max_amount_minor", "currency", "set_by", "set_at", "decision_ref")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, greatest(clock_timestamp(), coalesce((select max("set_at") from "autonomy_setting" where "scope_key" = ?), '-infinity'::timestamptz) + interval '1 millisecond'), ?)
       returning *`,
      [
        generateEntityId(undefined, "gaut"),
        scope_key,
        v.action,
        v.agent_id ?? null,
        v.store_id ?? null,
        v.market ?? null,
        v.supplier_id ?? null,
        v.risk ?? null,
        v.level,
        max,
        raw(max),
        v.currency ?? null,
        actor.id,
        scope_key,
        v.decision_ref ?? null,
      ]
    )
    return toSetting(rows[0])
  }

  /** Current settings (latest per scope), or the full history. */
  @InjectManager()
  async listAutonomy(
    filter: {
      action?: string
      store_id?: string | null
      history?: boolean
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AutonomyRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"deleted_at" is null`]
    const params: unknown[] = []
    if (filter.action) {
      where.push(`"action" = ?`)
      params.push(filter.action)
    }
    if (filter.store_id !== undefined) {
      where.push(
        filter.store_id === null ? `"store_id" is null` : `"store_id" = ?`
      )
      if (filter.store_id !== null) params.push(filter.store_id)
    }
    const q = filter.history
      ? `select * from "autonomy_setting" where ${where.join(" and ")} order by "set_at" desc, "id" desc`
      : `select * from (select distinct on ("scope_key") * from "autonomy_setting" where ${where.join(" and ")}
           order by "scope_key", "set_at" desc, "id" desc) s order by "action", "scope_key"`
    const rows = await sql.execute(`${q} limit ? offset ?`, [
      ...params,
      filter.limit ?? 100,
      filter.offset ?? 0,
    ])
    return rows.map(toSetting)
  }
}

export default GovernanceModuleService
