import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type {
  ExceptionPort,
  OpenExceptionInput,
} from "../../lib/ops/exception-port"
import { currentRequestId } from "../../lib/request-context"
import OpsException from "./models/ops-exception"
import OpsExceptionEvent from "./models/ops-exception-event"
import OpsAlertKv from "./models/ops-alert-kv"
import OpsJobFailure from "./models/ops-job-failure"
import {
  EXCEPTION_KINDS,
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  OpsExceptionError,
  RESOLUTION_NOTE_CODES,
  checkActor,
  checkNoteCode,
  checkOpenInput,
  escalatedSeverity,
  requireAdmin,
  type Actor,
  type ExceptionKindT,
  type ExceptionStatus,
  type Severity,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type ExceptionRow = {
  id: string
  kind: ExceptionKindT
  severity: Severity
  store_id: string
  order_id: string | null
  subject_type: string
  subject_id: string
  dedupe_key: string
  status: ExceptionStatus
  reason_code: string
  evidence: Record<string, unknown>
  responsible_role: string
  recommended_action: string
  retry_eligible: boolean
  attempts: number
  max_attempts: number
  next_attempt_at: Date | null
  approval_required: boolean
  created_at: Date
  resolved_at: Date | null
}

export type ExceptionEventRow = {
  id: string
  exception_id: string
  at: Date
  actor_type: Actor["type"]
  actor_id: string
  action: string
  note_code: string | null
}

export type ExceptionFilter = {
  store_id: string
  status?: ExceptionStatus
  kind?: ExceptionKindT
  severity?: Severity
  order_id?: string
  limit?: number
  offset?: number
}

const date = (v: unknown) => (v ? new Date(v as string) : null)
const toRow = (r: Record<string, any>): ExceptionRow => ({
  id: r.id,
  kind: r.kind,
  severity: r.severity,
  store_id: r.store_id,
  order_id: r.order_id ?? null,
  subject_type: r.subject_type,
  subject_id: r.subject_id,
  dedupe_key: r.dedupe_key,
  status: r.status,
  reason_code: r.reason_code,
  evidence:
    typeof r.evidence === "string"
      ? JSON.parse(r.evidence)
      : (r.evidence ?? {}),
  responsible_role: r.responsible_role,
  recommended_action: r.recommended_action,
  retry_eligible: r.retry_eligible,
  attempts: Number(r.attempts),
  max_attempts: Number(r.max_attempts),
  next_attempt_at: date(r.next_attempt_at),
  approval_required: r.approval_required,
  created_at: new Date(r.created_at),
  resolved_at: date(r.resolved_at),
})
const toEvent = (r: Record<string, any>): ExceptionEventRow => ({
  id: r.id,
  exception_id: r.exception_id,
  at: new Date(r.at),
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  action: r.action,
  note_code: r.note_code ?? null,
})

const notFound = () =>
  new OpsExceptionError("exception_not_found", 404, "exception not found")
const closed = () =>
  new OpsExceptionError(
    "exception_closed",
    409,
    "exception is already resolved or dismissed"
  )
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new OpsExceptionError(
    "write_forbidden",
    403,
    "exceptions are written only through the ops exception service"
  )
}

/** Actor recorded when a caller opens through the port without naming one. */
export const PORT_ACTOR: Actor = { type: "system", id: "exception_port" }

/** How often `open` retries when the conflicting exception closes mid-call. */
export const OPEN_RACE_RETRIES = 3

const OPEN_PREDICATE = `"status" not in ('resolved', 'dismissed') and "deleted_at" is null`

/**
 * Operational exception queue (commerce-operations.md 4.6). Implements
 * `ExceptionPort`; registered as `ops_exception`.
 *
 * - `open` is idempotent on `dedupe_key` while the exception is open: one
 *   insert with ON CONFLICT on the partial unique index, so concurrent opens
 *   create exactly one row.
 * - Retries are bounded: `recordAttempt` counts a failed attempt and, at
 *   `max_attempts`, turns retries off and escalates. It never schedules more.
 * - Events are append-only; the generated CRUD writers throw.
 * - Resolve and dismiss need an admin actor; the routes check the user.
 */
class OpsExceptionModuleService
  extends MedusaService({
    OpsException,
    OpsExceptionEvent,
    OpsAlertKv,
    OpsJobFailure,
  })
  implements ExceptionPort
{
  createOpsExceptions = refuse
  updateOpsExceptions = refuse
  deleteOpsExceptions = refuse
  softDeleteOpsExceptions = refuse
  restoreOpsExceptions = refuse
  createOpsExceptionEvents = refuse
  updateOpsExceptionEvents = refuse
  deleteOpsExceptionEvents = refuse
  softDeleteOpsExceptionEvents = refuse
  restoreOpsExceptionEvents = refuse

  @InjectManager()
  async open(
    input: OpenExceptionInput,
    actor: Actor = PORT_ACTOR,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ id: string; created: boolean; exception: ExceptionRow }> {
    return this.open_(input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async open_(
    input: OpenExceptionInput,
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ id: string; created: boolean; exception: ExceptionRow }> {
    const x = checkOpenInput(withRequestEvidence(input))
    const who = checkActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    for (let attempt = 0; attempt < OPEN_RACE_RETRIES; attempt++) {
      const out = await this.tryOpen(sql, x, who)
      if (out) return out
    }
    throw new OpsExceptionError(
      "dedupe_retry_exhausted",
      409,
      "the exception kept changing while it was opened; try again"
    )
  }

  /** One insert-or-read; null when the conflicting row closed in between. */
  private async tryOpen(
    sql: Sql,
    x: ReturnType<typeof checkOpenInput>,
    who: Actor
  ): Promise<{ id: string; created: boolean; exception: ExceptionRow } | null> {
    const inserted = await sql.execute(
      `insert into "ops_exception" ("id", "kind", "severity", "store_id", "order_id", "subject_type", "subject_id", "dedupe_key", "status", "reason_code", "evidence", "responsible_role", "recommended_action", "retry_eligible", "attempts", "max_attempts", "approval_required")
       values (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?::jsonb, ?, ?, ?, 0, ?, ?)
       on conflict ("dedupe_key") where ${OPEN_PREDICATE} do nothing
       returning *`,
      [
        generateEntityId(undefined, "opsexc"),
        x.kind,
        x.severity,
        x.store_id,
        x.order_id,
        x.subject_type,
        x.subject_id,
        x.dedupe_key,
        x.reason_code,
        JSON.stringify(x.evidence),
        x.responsible_role,
        x.recommended_action,
        x.retry_eligible,
        x.max_attempts,
        x.approval_required,
      ]
    )
    if (inserted[0]) {
      await this.event(sql, inserted[0].id, who, "opened", null)
      return {
        id: inserted[0].id,
        created: true,
        exception: toRow(inserted[0]),
      }
    }
    const existing = [await this.findOpen(sql, x.dedupe_key)]
    // The conflicting row was closed between the insert and this read: try again (bounded).
    if (!existing[0]) return null
    // dedupe_key is unique across stores: never hand one store another store's exception.
    if (existing[0].store_id !== x.store_id)
      throw new OpsExceptionError(
        "dedupe_key_store_mismatch",
        409,
        "this dedupe_key is open for another store; include the store in the key"
      )
    return { id: existing[0].id, created: false, exception: toRow(existing[0]) }
  }

  /**
   * Records one failed automatic attempt. At `max_attempts` the exception
   * stops being retry-eligible, its severity rises one step and an
   * `escalated` event is written. Refuses a closed or no-longer-eligible
   * exception (409), so a caller can never loop.
   */
  @InjectManager()
  async recordAttempt(
    id: string,
    input: { next_attempt_at?: Date | string | null } = {},
    actor: Actor = PORT_ACTOR,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow> {
    return this.recordAttempt_(id, input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordAttempt_(
    id: string,
    input: { next_attempt_at?: Date | string | null },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow> {
    const who = checkActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const row = await this.lock(sql, id)
    if (row.status === "resolved" || row.status === "dismissed") throw closed()
    if (!row.retry_eligible)
      throw new OpsExceptionError(
        "retry_not_eligible",
        409,
        "no automatic retry is allowed for this exception"
      )
    const attempts = Number(row.attempts) + 1
    await this.event(sql, id, who, "retry", null)
    if (attempts >= Number(row.max_attempts)) {
      const rows = await sql.execute(
        `update "ops_exception" set "attempts" = ?, "retry_eligible" = false, "next_attempt_at" = null, "severity" = ?, "updated_at" = now()
         where "id" = ? returning *`,
        [attempts, escalatedSeverity(row.severity), id]
      )
      await this.event(sql, id, PORT_ACTOR, "escalated", "max_attempts_reached")
      return toRow(rows[0])
    }
    const next = input?.next_attempt_at
      ? new Date(input.next_attempt_at as string)
      : null
    if (next && Number.isNaN(next.getTime()))
      throw new OpsExceptionError(
        "invalid_request",
        400,
        "next_attempt_at is invalid"
      )
    const rows = await sql.execute(
      `update "ops_exception" set "attempts" = ?, "next_attempt_at" = ?, "updated_at" = now() where "id" = ? returning *`,
      [attempts, next, id]
    )
    return toRow(rows[0])
  }

  /** Admin only. 404 outside the given store, 409 when already closed. */
  @InjectManager()
  async resolve(
    id: string,
    input: { store_id: string; note_code: string },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow> {
    return this.close_(id, input, actor, "resolved", sharedContext)
  }

  /** Admin only. 404 outside the given store, 409 when already closed. */
  @InjectManager()
  async dismiss(
    id: string,
    input: { store_id: string; note_code: string },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow> {
    return this.close_(id, input, actor, "dismissed", sharedContext)
  }

  @InjectTransactionManager()
  protected async close_(
    id: string,
    input: { store_id: string; note_code: string },
    actor: Actor,
    to: "resolved" | "dismissed",
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow> {
    const who = requireAdmin(actor)
    const note = checkNoteCode(input?.note_code)
    const sql = sharedContext.transactionManager as unknown as Sql
    const row = await this.lock(sql, id, input?.store_id)
    if (row.status === "resolved" || row.status === "dismissed") throw closed()
    // SEC-0915-08: an exception that needs approval is never dismissed; an
    // admin user resolves it with a resolution note (rules.ts).
    if (row.approval_required) {
      if (to === "dismissed")
        throw new OpsExceptionError(
          "approval_required",
          403,
          "this exception needs approval: resolve it with a resolution note, it cannot be dismissed"
        )
      if (!(RESOLUTION_NOTE_CODES as readonly string[]).includes(note))
        throw new OpsExceptionError(
          "resolution_note_required",
          400,
          "resolving an exception that needs approval takes a resolution note"
        )
    }
    const rows = await sql.execute(
      `update "ops_exception" set "status" = ?, "resolved_at" = now(), "next_attempt_at" = null, "updated_at" = now() where "id" = ? returning *`,
      [to, id]
    )
    await this.event(sql, id, who, to, note)
    return toRow(rows[0])
  }

  /** Appends a coded note. 404 outside the given store. */
  @InjectManager()
  async addNote(
    id: string,
    input: { store_id: string; note_code: string },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionEventRow> {
    return this.addNote_(id, input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async addNote_(
    id: string,
    input: { store_id: string; note_code: string },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionEventRow> {
    const who = checkActor(actor)
    const note = checkNoteCode(input?.note_code)
    const sql = sharedContext.transactionManager as unknown as Sql
    await this.lock(sql, id, input?.store_id)
    return this.event(sql, id, who, "note", note)
  }

  /** Exceptions of one store, newest first, with the total count. */
  @InjectManager()
  async list(
    filter: ExceptionFilter,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ exceptions: ExceptionRow[]; count: number }> {
    const store_id = filter?.store_id
    if (typeof store_id !== "string" || !store_id)
      throw new OpsExceptionError(
        "invalid_request",
        400,
        "store_id is required"
      )
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [store_id]
    const add = (
      col: string,
      v: string | undefined,
      list?: readonly string[]
    ) => {
      if (v === undefined) return
      if (list && !list.includes(v))
        throw new OpsExceptionError("invalid_request", 400, `${col} is invalid`)
      where.push(`"${col}" = ?`)
      params.push(v)
    }
    add("status", filter.status, EXCEPTION_STATUSES)
    add("kind", filter.kind, EXCEPTION_KINDS)
    add("severity", filter.severity, EXCEPTION_SEVERITIES)
    add("order_id", filter.order_id)
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 50), 1), 200)
    const offset = Math.max(Math.trunc(filter.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "ops_exception" where ${where.join(" and ")} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    const count = await sql.execute(
      `select count(*)::int as n from "ops_exception" where ${where.join(" and ")}`,
      params
    )
    return { exceptions: rows.map(toRow), count: Number(count[0].n) }
  }

  /** One exception with its events (oldest first); 404 outside the store. */
  @InjectManager()
  async getException(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ExceptionRow & { events: ExceptionEventRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "ops_exception" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!rows[0]) throw notFound()
    const events = await sql.execute(
      `select * from "ops_exception_event" where "exception_id" = ? and "deleted_at" is null order by "at" asc, "id" asc`,
      [id]
    )
    return { ...toRow(rows[0]), events: events.map(toEvent) }
  }

  /** The open exception for a dedupe key, or null (separate so the race path is testable). */
  protected async findOpen(
    sql: Sql,
    dedupe_key: string
  ): Promise<Record<string, any> | null> {
    const rows = await sql.execute(
      `select * from "ops_exception" where "dedupe_key" = ? and ${OPEN_PREDICATE} limit 1`,
      [dedupe_key]
    )
    return rows[0] ?? null
  }

  private async lock(
    sql: Sql,
    id: string,
    store_id?: string
  ): Promise<Record<string, any>> {
    if (typeof id !== "string" || !id) throw notFound()
    const rows = await sql.execute(
      `select * from "ops_exception" where "id" = ? and "deleted_at" is null for update`,
      [id]
    )
    if (!rows[0]) throw notFound()
    if (store_id !== undefined && rows[0].store_id !== store_id)
      throw notFound()
    return rows[0]
  }

  private async event(
    sql: Sql,
    exception_id: string,
    actor: Actor,
    action: string,
    note_code: string | null
  ): Promise<ExceptionEventRow> {
    const rows = await sql.execute(
      `insert into "ops_exception_event" ("id", "exception_id", "at", "actor_type", "actor_id", "action", "note_code")
       values (?, ?, clock_timestamp(), ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "opsexev"),
        exception_id,
        actor.type,
        actor.id,
        action,
        note_code,
      ]
    )
    return toEvent(rows[0])
  }
}

export default OpsExceptionModuleService

/**
 * B138-04: an exception opened while an HTTP request is handled records that
 * request's id in its evidence (`request_id`), so the owner's exception links
 * to the request's log lines. Outside a request (jobs, subscribers) nothing is
 * added; an evidence that already names a request_id is kept as it is.
 */
export function withRequestEvidence(
  input: OpenExceptionInput
): OpenExceptionInput {
  const id = currentRequestId()
  const ev = (input as { evidence?: unknown })?.evidence
  if (
    !id ||
    !ev ||
    typeof ev !== "object" ||
    Array.isArray(ev) ||
    (ev as Record<string, unknown>).request_id !== undefined
  )
    return input
  return {
    ...input,
    evidence: { ...(ev as Record<string, unknown>), request_id: id },
  }
}
