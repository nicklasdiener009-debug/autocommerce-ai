import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import { LifecycleError } from "./errors"
import {
  CRITICAL_DELAY_MS,
  ownApprovalPhrase,
} from "../../lib/governance/self-confirm"
import Approval from "./models/approval"
import LifecycleEvent from "./models/lifecycle-event"
import {
  ACTOR_TYPES,
  APPROVAL_SUBJECTS,
  approvalValid,
  checkTransition,
  effectiveDecision,
  isLifecycleState,
  approvalExpiryAllowed,
  isApprovalNoteCode,
  OWNER_CONFIRMED_NOTE,
  type Actor,
  type ApprovalBinding,
  type ApprovalDecision,
  type ApprovalNoteCode,
  type ApprovalSubject,
  type LifecycleState,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type LifecycleEventRow = {
  id: string
  link_id: string
  product_id: string | null
  store_id: string | null
  from: LifecycleState | null
  to: LifecycleState
  at: Date
  actor_type: Actor["actor_type"]
  actor_id: string
  evidence_ref: string
  rule_version: string
}

export type ApprovalRow = {
  id: string
  subject_type: ApprovalSubject
  subject_id: string
  store_id: string | null
  validation_run_id: string | null
  requested_by: Actor
  requested_at: Date
  expires_at: Date
  decision: ApprovalDecision
  decided_by: string | null
  decided_at: Date | null
  note: string | null
  evidence_snapshot_hash: string
  consumed_at: Date | null
}

export type TransitionInput = {
  link_id: string
  product_id?: string | null
  store_id?: string | null
  from: LifecycleState | null
  to: LifecycleState
  actor: Actor
  evidence_ref: string
  rule_version: string
}

export type ApprovalRequest = {
  subject_type: ApprovalSubject
  subject_id: string
  store_id?: string | null
  validation_run_id?: string | null
  actor: Actor
  expires_at: Date | string
  evidence_snapshot_hash: string
}

export type DecisionInput = {
  decision: "approved" | "rejected"
  note?: ApprovalNoteCode | null
}

export type ApprovalHashReader = (
  transaction: Sql,
  approval: ApprovalRow
) => Promise<string>
export type ApprovalGuardedWrite<T> = (transaction: Sql) => Promise<T>
export type AdminUserResolver = {
  retrieveUser(id: string): Promise<{
    id: string
    deleted_at?: Date | string | null
  }>
}

/** The parts of Medusa's `auth_context` a decision needs. */
export type AuthContextLike =
  | { actor_type?: string; actor_id?: string }
  | null
  | undefined

const ID = /^[A-Za-z0-9_-]{1,128}$/
const TEXT_MAX = 256
const NOTE_MAX = 1000
const ONE_SHOT_SUBJECTS = new Set<ApprovalSubject>(["price", "publication"])

const bad = (message: string) =>
  new LifecycleError("invalid_request", 400, message)

/** The stored requester ({actor_type, actor_id}), or null when unreadable. */
function requesterOf(
  raw: unknown
): { actor_type: string; actor_id: string } | null {
  try {
    const v = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      actor_type?: unknown
      actor_id?: unknown
    } | null
    return v &&
      typeof v.actor_type === "string" &&
      typeof v.actor_id === "string"
      ? { actor_type: v.actor_type, actor_id: v.actor_id }
      : null
  } catch {
    return null
  }
}
const forbiddenWrite = () =>
  new LifecycleError(
    "write_forbidden",
    403,
    "lifecycle rows are written only through the lifecycle service"
  )

function requireId(v: unknown, name: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw bad(`${name} is invalid`)
  return v
}
function optionalId(v: unknown, name: string): string | null {
  return v === undefined || v === null ? null : requireId(v, name)
}
function requireText(v: unknown, name: string): string {
  if (typeof v !== "string" || v.length === 0 || v.length > TEXT_MAX)
    throw bad(`${name} is invalid`)
  return v
}
function requireActor(v: unknown): Actor {
  const a = v as Actor | undefined
  if (
    !a ||
    typeof a !== "object" ||
    !(ACTOR_TYPES as readonly string[]).includes(a.actor_type)
  )
    throw bad("actor is invalid")
  return {
    actor_type: a.actor_type,
    actor_id: requireId(a.actor_id, "actor_id"),
  }
}

const toEvent = (r: Record<string, any>): LifecycleEventRow => ({
  id: r.id,
  link_id: r.link_id,
  product_id: r.product_id ?? null,
  store_id: r.store_id ?? null,
  from:
    r.from === null || r.from === undefined
      ? null
      : (Number(r.from) as LifecycleState),
  to: Number(r.to) as LifecycleState,
  at: new Date(r.at),
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  evidence_ref: r.evidence_ref,
  rule_version: r.rule_version,
})

const toApproval = (r: Record<string, any>): ApprovalRow => ({
  id: r.id,
  subject_type: r.subject_type,
  subject_id: r.subject_id,
  store_id: r.store_id ?? null,
  validation_run_id: r.validation_run_id ?? null,
  requested_by:
    typeof r.requested_by === "string"
      ? JSON.parse(r.requested_by)
      : r.requested_by,
  requested_at: new Date(r.requested_at),
  expires_at: new Date(r.expires_at),
  decision: r.decision,
  decided_by: r.decided_by ?? null,
  decided_at: r.decided_at ? new Date(r.decided_at) : null,
  note: r.note ?? null,
  evidence_snapshot_hash: r.evidence_snapshot_hash,
  consumed_at: r.consumed_at ? new Date(r.consumed_at) : null,
})

/**
 * Shared lifecycle module (product-lifecycle.md sections 2, 4, 5.1 and 9).
 *
 * - `lifecycle_event` is append-only and written only by `recordTransition`;
 *   writes for one link are serialised by a transaction-scoped advisory lock,
 *   so the gate check and the insert see the same current state.
 * - `approval` rows are created `pending` by `requestApproval`; only
 *   `decideApproval`, for an admin user (`auth_context.actor_type` "user"),
 *   sets `approved` or `rejected`. Expiry and evidence hash are checked on
 *   read (`isApprovalValid`, `effectiveDecision`); rows are never edited for it.
 *
 * The generated CRUD methods are named `*Records`; their write variants are
 * disabled (they throw `write_forbidden`), so no other code path can set
 * `approved` or rewrite history. Reads stay available.
 */
/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw forbiddenWrite()
}

class LifecycleModuleService extends MedusaService({
  LifecycleEventRecord: LifecycleEvent,
  ApprovalRecord: Approval,
}) {
  // ----- generated writers disabled (append-only events, decision control) --
  createLifecycleEventRecords = refuse
  updateLifecycleEventRecords = refuse
  deleteLifecycleEventRecords = refuse
  softDeleteLifecycleEventRecords = refuse
  restoreLifecycleEventRecords = refuse
  createApprovalRecords = refuse
  updateApprovalRecords = refuse
  deleteApprovalRecords = refuse
  softDeleteApprovalRecords = refuse
  restoreApprovalRecords = refuse

  // ----- lifecycle events ----------------------------------------------------

  /** Records one transition after checking it against the current state. */
  @InjectManager()
  async recordTransition(
    input: TransitionInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LifecycleEventRow> {
    return this.recordTransition_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordTransition_(
    input: TransitionInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LifecycleEventRow> {
    const link_id = requireId(input?.link_id, "link_id")
    const product_id = optionalId(input.product_id, "product_id")
    const store_id = optionalId(input.store_id, "store_id")
    const actor = requireActor(input.actor)
    const evidence_ref = requireText(input.evidence_ref, "evidence_ref")
    const rule_version = requireText(input.rule_version, "rule_version")
    const from = input.from ?? null
    if (from !== null && !isLifecycleState(from)) throw bad("from is invalid")
    if (!isLifecycleState(input.to)) throw bad("to is invalid")

    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `lifecycle_event:${link_id}`,
    ])
    const last = await this.latestEvent(sql, link_id)
    checkTransition(last?.to ?? null, from, input.to)
    // Strictly increasing `at` per link, so "latest" is never ambiguous.
    const now = Date.now()
    const at = new Date(last ? Math.max(now, last.at.getTime() + 1) : now)
    const rows = await sql.execute(
      `insert into "lifecycle_event" ("id", "link_id", "product_id", "store_id", "from", "to", "at", "actor_type", "actor_id", "evidence_ref", "rule_version")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "lcevt"),
        link_id,
        product_id,
        store_id,
        from,
        input.to,
        at,
        actor.actor_type,
        actor.actor_id,
        evidence_ref,
        rule_version,
      ]
    )
    return toEvent(rows[0])
  }

  /** The record's current state, or null when it has no events. */
  @InjectManager()
  async currentState(
    link_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LifecycleState | null> {
    requireId(link_id, "link_id")
    const sql = sharedContext.manager as unknown as Sql
    return (await this.latestEvent(sql, link_id))?.to ?? null
  }

  /** All events of a record, oldest first. */
  @InjectManager()
  async listEvents(
    link_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LifecycleEventRow[]> {
    requireId(link_id, "link_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "lifecycle_event" where "link_id" = ? and "deleted_at" is null order by "at" asc, "id" asc`,
      [link_id]
    )
    return rows.map(toEvent)
  }

  /** Current states of many records (missing = no events). */
  @InjectManager()
  async currentStates(
    link_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Map<string, LifecycleState>> {
    const ids = [...new Set(link_ids.map((id) => requireId(id, "link_id")))]
    const out = new Map<string, LifecycleState>()
    if (!ids.length) return out
    const sql = sharedContext.manager as unknown as Sql
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500)
      const rows = await sql.execute(
        `select distinct on ("link_id") "link_id", "to" from "lifecycle_event"
         where "link_id" in (${chunk.map(() => "?").join(", ")}) and "deleted_at" is null
         order by "link_id", "at" desc, "id" desc`,
        chunk
      )
      for (const r of rows) out.set(r.link_id, Number(r.to) as LifecycleState)
    }
    return out
  }

  private async latestEvent(sql: Sql, link_id: string) {
    const rows = await sql.execute(
      `select * from "lifecycle_event" where "link_id" = ? and "deleted_at" is null order by "at" desc, "id" desc limit 1`,
      [link_id]
    )
    return rows[0] ? toEvent(rows[0]) : null
  }

  // ----- approvals -----------------------------------------------------------

  /** Creates a `pending` approval. Any actor may request; none grants here. */
  @InjectManager()
  async requestApproval(
    input: ApprovalRequest,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    if (!(APPROVAL_SUBJECTS as readonly string[]).includes(input?.subject_type))
      throw bad("subject_type is invalid")
    const subject_id = requireId(input.subject_id, "subject_id")
    const store_id = optionalId(input.store_id, "store_id")
    const validation_run_id = optionalId(
      input.validation_run_id,
      "validation_run_id"
    )
    const actor = requireActor(input.actor)
    const hash = requireText(
      input.evidence_snapshot_hash,
      "evidence_snapshot_hash"
    )
    const requested_at = new Date()
    const expires_at = new Date(input.expires_at as string)
    if (!approvalExpiryAllowed(expires_at, requested_at))
      throw bad(
        "expires_at must be in the future and no more than 30 days away"
      )
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "approval" ("id", "subject_type", "subject_id", "store_id", "validation_run_id", "requested_by", "requested_at", "expires_at", "decision", "evidence_snapshot_hash")
       values (?, ?, ?, ?, ?, ?::jsonb, ?, ?, 'pending', ?) returning *`,
      [
        generateEntityId(undefined, "appr"),
        input.subject_type,
        subject_id,
        store_id,
        validation_run_id,
        JSON.stringify(actor),
        requested_at,
        expires_at,
        hash,
      ]
    )
    return toApproval(rows[0])
  }

  /**
   * The only code path that sets `approved` (section 4). Needs
   * `auth_context.actor_type === "user"` (a person signed in to the admin);
   * an API key, a job or an agent gets 403 `approval_forbidden`. Only a
   * pending, unexpired approval can be decided, once.
   */
  @InjectManager()
  async decideApproval(
    id: string,
    input: DecisionInput,
    auth_context: AuthContextLike,
    users: AdminUserResolver,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    if (
      auth_context?.actor_type !== "user" ||
      typeof auth_context.actor_id !== "string" ||
      !ID.test(auth_context.actor_id)
    )
      throw new LifecycleError(
        "approval_forbidden",
        403,
        "only a signed-in admin user can decide an approval"
      )
    requireId(id, "id")
    let user: Awaited<ReturnType<AdminUserResolver["retrieveUser"]>> | null =
      null
    try {
      user = await users?.retrieveUser(auth_context.actor_id)
    } catch {
      // Missing and deleted users are not allowed to decide.
    }
    if (!user || user.id !== auth_context.actor_id || user.deleted_at)
      throw new LifecycleError(
        "approval_forbidden",
        403,
        "only an existing admin user can decide an approval"
      )
    if (input?.decision !== "approved" && input?.decision !== "rejected")
      throw bad("decision must be approved or rejected")
    const note = input.note ?? null
    if (note !== null && (!isApprovalNoteCode(note) || note.length > NOTE_MAX))
      throw bad("note must be a non-personal approval note code")
    if (note === OWNER_CONFIRMED_NOTE)
      throw bad("owner_confirmed is set only by the confirm route")
    const sql = sharedContext.manager as unknown as Sql
    const now = new Date()
    // B183-08 (lead DEC): the owner approves an agent's request in one step;
    // the owner's own request is a governance change (typed phrase after the
    // delay, confirmOwnApproval); a requester never approves its own request.
    const found = await sql.execute(
      `select "requested_by" from "approval" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (found[0] && input.decision === "approved") {
      const by = requesterOf(found[0].requested_by)
      if (!by)
        throw new LifecycleError(
          "approval_unverifiable",
          409,
          "the approval's requester cannot be read"
        )
      if (by.actor_id === auth_context.actor_id) {
        if (by.actor_type === "admin")
          throw new LifecycleError(
            "owner_request_needs_confirm",
            409,
            "your own request is confirmed with its phrase on the confirm route after 15 minutes"
          )
        throw new LifecycleError(
          "self_approval_forbidden",
          403,
          "a requester never approves its own request"
        )
      }
    }
    // One conditional update: a concurrent second decision matches no row.
    const rows = await sql.execute(
      `update "approval" set "decision" = ?, "decided_by" = ?, "decided_at" = ?, "note" = ?, "updated_at" = now()
       where "id" = ? and "deleted_at" is null and "decision" = 'pending' and "expires_at" > ? returning *`,
      [input.decision, auth_context.actor_id, now, note, id, now]
    )
    if (rows[0]) return toApproval(rows[0])
    const existing = await this.getApproval(id, sharedContext)
    if (!existing)
      throw new LifecycleError("not_found", 404, "approval not found")
    if (effectiveDecision(existing, now) === "expired")
      throw new LifecycleError("approval_expired", 409, "approval has expired")
    throw new LifecycleError(
      "approval_already_decided",
      409,
      "approval is already decided"
    )
  }

  /**
   * B183-08 (lead DEC): the admin who requested a lifecycle approval
   * confirms it themselves only here: requester only, pending and unexpired,
   * no earlier than CRITICAL_DELAY_MS after the request, with the exact
   * phrase `APPROVE <SUBJECT>`. The route has checked the password again
   * (step-up). Stored with note `owner_confirmed`; one conditional update,
   * so a replay or a race is refused.
   */
  @InjectManager()
  async confirmOwnApproval(
    id: string,
    input: { phrase: string },
    auth_context: AuthContextLike,
    users: AdminUserResolver,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow> {
    if (
      auth_context?.actor_type !== "user" ||
      typeof auth_context.actor_id !== "string" ||
      !ID.test(auth_context.actor_id)
    )
      throw new LifecycleError(
        "approval_forbidden",
        403,
        "only a signed-in admin user can confirm an approval"
      )
    const user_id = auth_context.actor_id
    let user: Awaited<ReturnType<AdminUserResolver["retrieveUser"]>> | null =
      null
    try {
      user = await users?.retrieveUser(user_id)
    } catch {
      // Missing and deleted users are not allowed to confirm.
    }
    if (!user || user.id !== user_id || user.deleted_at)
      throw new LifecycleError(
        "approval_forbidden",
        403,
        "only an existing admin user can confirm an approval"
      )
    requireId(id, "id")
    const sql = sharedContext.manager as unknown as Sql
    const now = new Date()
    const rows = await sql.execute(
      `select * from "approval" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (!rows[0])
      throw new LifecycleError("not_found", 404, "approval not found")
    const row = toApproval(rows[0])
    const by = requesterOf(rows[0].requested_by)
    if (!(by?.actor_type === "admin" && by.actor_id === user_id))
      throw new LifecycleError(
        "not_own_request",
        403,
        "only the admin who asked for this approval confirms it here"
      )
    const current = effectiveDecision(row, now)
    if (current === "expired")
      throw new LifecycleError("approval_expired", 409, "approval has expired")
    if (current !== "pending")
      throw new LifecycleError(
        "approval_already_decided",
        409,
        "approval is already decided"
      )
    if (
      typeof input?.phrase !== "string" ||
      input.phrase !== ownApprovalPhrase(row.subject_type)
    )
      throw new LifecycleError(
        "confirmation_phrase_mismatch",
        400,
        "type the confirmation phrase exactly"
      )
    const after = new Date(
      new Date(rows[0].requested_at).getTime() + CRITICAL_DELAY_MS
    )
    if (now < after)
      throw new LifecycleError(
        "cooling_off_active",
        409,
        `this approval can be confirmed from ${after.toISOString()}`
      )
    const updated = await sql.execute(
      `update "approval" set "decision" = 'approved', "decided_by" = ?, "decided_at" = ?, "note" = ?, "updated_at" = now()
       where "id" = ? and "deleted_at" is null and "decision" = 'pending' and "expires_at" > ? returning *`,
      [user_id, now, OWNER_CONFIRMED_NOTE, id, now]
    )
    if (!updated[0])
      throw new LifecycleError(
        "approval_already_decided",
        409,
        "approval is already decided"
      )
    return toApproval(updated[0])
  }

  @InjectManager()
  async getApproval(
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ApprovalRow | null> {
    if (typeof id !== "string" || !ID.test(id)) return null
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "approval" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    return rows[0] ? toApproval(rows[0]) : null
  }

  /**
   * Approvals, newest request first, with the decision as read at `now`
   * (`decision`) next to the stored one (`stored_decision`).
   */
  @InjectManager()
  async listApprovals(
    filter: {
      subject_type?: ApprovalSubject
      subject_id?: string
      store_id?: string
      decision?: ApprovalDecision
    } = {},
    page: { limit?: number; offset?: number } = {},
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    approvals: (ApprovalRow & { stored_decision: ApprovalDecision })[]
    count: number
  }> {
    const where: string[] = [`"deleted_at" is null`]
    const params: unknown[] = []
    if (filter.subject_type !== undefined) {
      if (
        !(APPROVAL_SUBJECTS as readonly string[]).includes(filter.subject_type)
      )
        throw bad("subject_type is invalid")
      where.push(`"subject_type" = ?`)
      params.push(filter.subject_type)
    }
    if (filter.subject_id !== undefined) {
      where.push(`"subject_id" = ?`)
      params.push(requireId(filter.subject_id, "subject_id"))
    }
    if (filter.store_id !== undefined) {
      where.push(`"store_id" = ?`)
      params.push(requireId(filter.store_id, "store_id"))
    }
    switch (filter.decision) {
      case undefined:
        break
      case "pending":
      case "approved":
        where.push(`"decision" = ? and "expires_at" > ?`)
        params.push(filter.decision, now)
        break
      case "rejected":
        where.push(`"decision" = 'rejected'`)
        break
      case "expired":
        where.push(
          `("decision" = 'expired' or ("decision" in ('pending', 'approved') and "expires_at" <= ?))`
        )
        params.push(now)
        break
      default:
        throw bad("decision is invalid")
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "approval" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "approval" where ${cond} order by "requested_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return {
      approvals: rows.map((r) => {
        const a = toApproval(r)
        return {
          ...a,
          stored_decision: a.decision,
          decision: effectiveDecision(a, now),
        }
      }),
      count: Number(count),
    }
  }

  /**
   * Re-reads the approval under a row lock and runs the guarded write on the
   * same transaction. Price and publication approvals are consumed before the
   * callback; a callback failure rolls consumption back with its write. The
   * current evidence hash is recomputed through a transaction-scoped reader.
   */
  @InjectManager()
  async consumeApproval<T>(
    id: string,
    binding: ApprovalBinding,
    recomputeCurrentHash: ApprovalHashReader,
    guardedWrite: ApprovalGuardedWrite<T>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<T> {
    return this.consumeApproval_(
      id,
      binding,
      recomputeCurrentHash,
      guardedWrite,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async consumeApproval_<T>(
    id: string,
    binding: ApprovalBinding,
    recomputeCurrentHash: ApprovalHashReader,
    guardedWrite: ApprovalGuardedWrite<T>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<T> {
    requireId(id, "id")
    if (
      !(APPROVAL_SUBJECTS as readonly string[]).includes(binding?.subject_type)
    )
      throw bad("subject_type is invalid")
    const expected: ApprovalBinding = {
      subject_type: binding.subject_type,
      subject_id: requireId(binding.subject_id, "subject_id"),
      store_id: optionalId(binding.store_id, "store_id"),
    }
    if (typeof recomputeCurrentHash !== "function")
      throw bad("recomputeCurrentHash is required")
    if (typeof guardedWrite !== "function")
      throw bad("guardedWrite is required")
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `approval_consumption:${id}`,
    ])
    const rows = await sql.execute(
      `select * from "approval" where "id" = ? and "deleted_at" is null for share`,
      [id]
    )
    const approval = rows[0] ? toApproval(rows[0]) : null
    if (!approval)
      throw new LifecycleError("approval_invalid", 409, "approval is not valid")
    const current_hash = requireText(
      await recomputeCurrentHash(sql, approval),
      "current_hash"
    )
    if (!approvalValid(approval, expected, current_hash, new Date()))
      throw new LifecycleError("approval_invalid", 409, "approval is not valid")
    if (ONE_SHOT_SUBJECTS.has(approval!.subject_type)) {
      const consumed = await sql.execute(
        `update "approval" set "consumed_at" = now(), "updated_at" = now()
         where "id" = ? and "consumed_at" is null returning "id"`,
        [id]
      )
      if (!consumed[0])
        throw new LifecycleError(
          "approval_already_consumed",
          409,
          "approval has already been consumed"
        )
    }
    return guardedWrite(sql)
  }

  /**
   * True only for an approved, unexpired, unconsumed approval that matches
   * the bound subject, store and evidence hash (section 5.1).
   */
  @InjectManager()
  async isApprovalValid(
    id: string,
    binding: ApprovalBinding,
    current_hash: string,
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    return approvalValid(
      await this.getApproval(id, sharedContext),
      binding,
      current_hash,
      now
    )
  }
}

export default LifecycleModuleService
