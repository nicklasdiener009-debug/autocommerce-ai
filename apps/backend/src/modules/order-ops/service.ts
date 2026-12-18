import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  InvalidTransitionError,
  ORDER_OPS,
  ORDER_OPS_STATUSES,
  type OrderOpsStatus,
} from "../../lib/order-ops/states"
import { OrderOpsError } from "./errors"
import OrderOps from "./models/order-ops"
import OrderOpsJobLease from "./models/order-ops-job-lease"
import OrderOpsNotice, {
  NOTICE_KINDS,
  NOTICE_STATUSES,
} from "./models/order-ops-notice"
import OrderOpsProcessedEvent from "./models/order-ops-processed-event"
import OrderOpsTransition from "./models/order-ops-transition"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type Actor = { type: "admin" | "system" | "agent"; id: string }
export type NoticeKind = (typeof NOTICE_KINDS)[number]
export type NoticeStatus = (typeof NOTICE_STATUSES)[number]

export type OrderOpsRow = {
  id: string
  order_id: string
  store_id: string
  status: OrderOpsStatus
  recorded_status: OrderOpsStatus | null
  attempts: number
  next_attempt_at: Date | null
  lease_owner: string | null
  lease_until: Date | null
  last_reason: string | null
  status_changed_at: Date
  created_at: Date
}

export type TransitionRow = {
  id: string
  from: OrderOpsStatus | null
  to: OrderOpsStatus
  actor_type: Actor["type"]
  actor_id: string
  reason_code: string
  evidence_ref: string | null
  at: Date
}

export type NoticeRow = {
  id: string
  order_id: string
  store_id: string
  kind: NoticeKind
  subject_ref: string
  dedupe_key: string
  status: NoticeStatus
  attempts: number
  next_attempt_at: Date | null
  lease_until: Date | null
  governance_key: string | null
  approval_request_id: string | null
  effect_mode: string | null
  last_reason: string | null
  sent_at: Date | null
}

export type NoticeInput = {
  order_id: string
  store_id: string
  kind: NoticeKind
  subject_ref: string
}

/** Statuses the sweep advances on its own. Side states wait for an admin or an event. */
export const SWEEPABLE_STATUSES: readonly OrderOpsStatus[] = [
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "fulfilled",
]

const SIDE_STATES = new Set<OrderOpsStatus>(
  Object.keys(ORDER_OPS.resumable) as OrderOpsStatus[]
)

const ID = /^[A-Za-z0-9_:.-]{1,128}$/
const REASON = /^[a-z0-9_:.-]{1,96}$/

function id(v: unknown, field: string): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new OrderOpsError("invalid_request", 400, `${field} is invalid`)
  return v
}

function reason(v: unknown): string {
  if (typeof v !== "string" || !REASON.test(v))
    throw new OrderOpsError("invalid_request", 400, "reason_code is invalid")
  return v
}

function actorOf(a: unknown): Actor {
  const x = a as Actor | undefined
  if (
    !x ||
    (x.type !== "admin" && x.type !== "system" && x.type !== "agent") ||
    !ID.test(String(x.id ?? ""))
  )
    throw new OrderOpsError("invalid_request", 400, "actor is invalid")
  return { type: x.type, id: x.id }
}

function ms(v: unknown, field: string, max: number): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw new OrderOpsError("invalid_request", 400, `${field} is invalid`)
  return n
}

const bound = (v: unknown, fallback: number, max: number) => {
  const n = Math.trunc(Number(v ?? fallback))
  return Math.min(Math.max(Number.isFinite(n) ? n : fallback, 1), max)
}

const date = (v: unknown) => (v ? new Date(v as string) : null)
const marks = (n: unknown[]) => n.map(() => "?").join(", ")

function toOps(r: any): OrderOpsRow {
  return {
    id: r.id,
    order_id: r.order_id,
    store_id: r.store_id,
    status: r.status,
    recorded_status: r.recorded_status ?? null,
    attempts: Number(r.attempts ?? 0),
    next_attempt_at: date(r.next_attempt_at),
    lease_owner: r.lease_owner ?? null,
    lease_until: date(r.lease_until),
    last_reason: r.last_reason ?? null,
    status_changed_at: new Date(r.status_changed_at),
    created_at: new Date(r.created_at),
  }
}

function toNotice(r: any): NoticeRow {
  return {
    id: r.id,
    order_id: r.order_id,
    store_id: r.store_id,
    kind: r.kind,
    subject_ref: r.subject_ref,
    dedupe_key: r.dedupe_key,
    status: r.status,
    attempts: Number(r.attempts ?? 0),
    next_attempt_at: date(r.next_attempt_at),
    lease_until: date(r.lease_until),
    governance_key: r.governance_key ?? null,
    approval_request_id: r.approval_request_id ?? null,
    effect_mode: r.effect_mode ?? null,
    last_reason: r.last_reason ?? null,
    sent_at: date(r.sent_at),
  }
}

/** Dedupe key per order and event (contract 4.8): order level for shipped/delivered, per parcel otherwise. */
export function noticeDedupeKey(n: NoticeInput): string {
  return n.kind === "shipped" || n.kind === "delivered"
    ? `${n.order_id}:${n.kind}`
    : `${n.order_id}:${n.kind}:${n.subject_ref}`
}

type TransitionStep = {
  from: OrderOpsStatus | null
  to: OrderOpsStatus
  actor: Actor
  reason_code: string
  evidence_ref: string | null
}

const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new OrderOpsError(
    "write_forbidden",
    403,
    "order operations are written only through the order_ops service"
  )
}

const notFound = () => new OrderOpsError("not_found", 404, "not found")

/**
 * Order operations storage (commerce-operations.md 4.1, 2.4, 4.8). The
 * orchestration (src/workflows/order-ops) runs in the app container and
 * calls these methods; this service never reaches another module.
 *
 * - One `order_ops` row per Medusa order, created idempotently.
 * - Status changes only through `transition`: checked against the frozen
 *   ORDER_OPS table, conditional on the expected current status and the
 *   caller's lease, each step stored as an append-only transition row.
 * - Consumer dedupe: `processed_event` is written in the same transaction as
 *   the effect (creation, or scheduling the order for the next advance).
 * - Notices: unique per dedupe key, claimed before the provider call.
 */
class OrderOpsModuleService extends MedusaService({
  OrderOps,
  OrderOpsTransition,
  OrderOpsProcessedEvent,
  OrderOpsNotice,
  OrderOpsJobLease,
}) {
  createOrderOps = refuse
  updateOrderOps = refuse
  deleteOrderOps = refuse
  softDeleteOrderOps = refuse
  restoreOrderOps = refuse
  createOrderOpsTransitions = refuse
  updateOrderOpsTransitions = refuse
  deleteOrderOpsTransitions = refuse
  softDeleteOrderOpsTransitions = refuse
  restoreOrderOpsTransitions = refuse
  createOrderOpsProcessedEvents = refuse
  updateOrderOpsProcessedEvents = refuse
  deleteOrderOpsProcessedEvents = refuse
  softDeleteOrderOpsProcessedEvents = refuse
  restoreOrderOpsProcessedEvents = refuse
  createOrderOpsNotices = refuse
  updateOrderOpsNotices = refuse
  deleteOrderOpsNotices = refuse
  softDeleteOrderOpsNotices = refuse
  restoreOrderOpsNotices = refuse
  createOrderOpsJobLeases = refuse
  updateOrderOpsJobLeases = refuse
  deleteOrderOpsJobLeases = refuse
  softDeleteOrderOpsJobLeases = refuse
  restoreOrderOpsJobLeases = refuse

  // ----- creation and event dedupe ---------------------------------------------------

  /**
   * Creates the order's operations row (status `received`) unless it exists.
   * With `event`, the processed_event marker is inserted in the same
   * transaction: a redelivered event is reported as `duplicate_event` and
   * changes nothing.
   */
  @InjectManager()
  async ensure(
    input: {
      order_id: string
      store_id: string
      actor: Actor
      event?: { event_id: string; consumer: string }
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    order_ops: OrderOpsRow
    created: boolean
    duplicate_event: boolean
  }> {
    return this.ensure_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async ensure_(
    input: Parameters<OrderOpsModuleService["ensure"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ) {
    const order_id = id(input?.order_id, "order_id")
    const store_id = id(input.store_id, "store_id")
    const actor = actorOf(input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    if (input.event) {
      const fresh = await this.markProcessed(sql, input.event)
      if (!fresh) {
        const [row] = await sql.execute(
          `select * from "order_ops" where "order_id" = ? and "deleted_at" is null`,
          [order_id]
        )
        if (row)
          return {
            order_ops: toOps(row),
            created: false,
            duplicate_event: true,
          }
        // The marker exists but the row does not (cannot happen: same
        // transaction); treat as a duplicate and create nothing.
        throw new OrderOpsError("not_found", 404, "order operations missing")
      }
    }
    const [inserted] = await sql.execute(
      `insert into "order_ops" ("id", "order_id", "store_id", "status", "attempts", "next_attempt_at", "status_changed_at", "created_at", "updated_at")
       values (?, ?, ?, 'received', 0, clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp())
       on conflict ("order_id") where "deleted_at" is null do nothing returning *`,
      [generateEntityId(undefined, "ordops"), order_id, store_id]
    )
    if (inserted) {
      await this.insertTransition(sql, toOps(inserted), [
        {
          from: null,
          to: "received",
          actor,
          reason_code: "order_placed",
          evidence_ref: null,
        },
      ])
      return {
        order_ops: toOps(inserted),
        created: true,
        duplicate_event: false,
      }
    }
    const [row] = await sql.execute(
      `select * from "order_ops" where "order_id" = ? and "deleted_at" is null`,
      [order_id]
    )
    return { order_ops: toOps(row), created: false, duplicate_event: false }
  }

  /**
   * Consumer effect for a business event about an existing order: schedule
   * the order for the next advance (next_attempt_at = now) and insert the
   * processed_event marker in the same transaction. No order row → no
   * marker (the sweep that creates the row re-derives the work).
   */
  @InjectManager()
  async scheduleFromEvent(
    input: { order_id: string; event_id: string; consumer: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ found: boolean; duplicate: boolean }> {
    return this.scheduleFromEvent_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async scheduleFromEvent_(
    input: { order_id: string; event_id: string; consumer: string },
    @MedusaContext() sharedContext: Context = {}
  ) {
    const order_id = id(input?.order_id, "order_id")
    const sql = sharedContext.transactionManager as unknown as Sql
    const [row] = await sql.execute(
      `select "id", "status" from "order_ops" where "order_id" = ? and "deleted_at" is null for update`,
      [order_id]
    )
    if (!row) return { found: false, duplicate: false }
    if (!(await this.markProcessed(sql, input)))
      return { found: true, duplicate: true }
    await sql.execute(
      `update "order_ops" set "next_attempt_at" = clock_timestamp(), "wake_requested_at" = clock_timestamp(), "updated_at" = clock_timestamp()
       where "id" = ? and "status" not in ('completed', 'cancelled')`,
      [row.id]
    )
    return { found: true, duplicate: false }
  }

  private async markProcessed(
    sql: Sql,
    e: { event_id: string; consumer: string }
  ): Promise<boolean> {
    const rows = await sql.execute(
      `insert into "order_ops_processed_event" ("id", "event_id", "consumer", "processed_at", "created_at", "updated_at")
       values (?, ?, ?, clock_timestamp(), clock_timestamp(), clock_timestamp())
       on conflict ("event_id", "consumer") where "deleted_at" is null do nothing returning "id"`,
      [
        generateEntityId(undefined, "ordpe"),
        id(e?.event_id, "event_id"),
        id(e.consumer, "consumer"),
      ]
    )
    return rows.length === 1
  }

  // ----- reads -----------------------------------------------------------------------

  @InjectManager()
  async get(
    order_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderOpsRow> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "order_ops" where "order_id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id(order_id, "order_id"), id(store_id, "store_id")]
    )
    if (!row) throw notFound()
    return toOps(row)
  }

  @InjectManager()
  async list(
    filter: { store_id: string; status?: OrderOpsStatus },
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ order_ops: OrderOpsRow[]; count: number }> {
    const where = [`"deleted_at" is null`, `"store_id" = ?`]
    const params: unknown[] = [id(filter?.store_id, "store_id")]
    if (filter.status !== undefined) {
      if (!ORDER_OPS_STATUSES.includes(filter.status))
        throw new OrderOpsError("invalid_request", 400, "status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const limit = bound(page?.limit, 50, 100)
    const offset = Math.max(Math.trunc(Number(page?.offset ?? 0)) || 0, 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "order_ops" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "order_ops" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { order_ops: rows.map(toOps), count: Number(count) }
  }

  /** Orders of one store counted per status (every status present, zero when none). */
  @InjectManager()
  async statusSummary(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    store_id: string
    total: number
    by_status: Record<string, number>
  }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "status", count(*)::int as count from "order_ops" where "store_id" = ? and "deleted_at" is null group by "status"`,
      [id(store_id, "store_id")]
    )
    const by_status: Record<string, number> = Object.fromEntries(
      ORDER_OPS_STATUSES.map((s) => [s, 0])
    )
    let total = 0
    for (const r of rows) {
      const n = Number(r.count)
      if (r.status in by_status) by_status[r.status] = n
      total += n
    }
    return { store_id, total, by_status }
  }

  /** The order's operations row with its transitions and notices (store-scoped, 404 otherwise). */
  @InjectManager()
  async history(
    order_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    order_ops: OrderOpsRow
    transitions: TransitionRow[]
    notices: NoticeRow[]
  }> {
    const order_ops = await this.get(order_id, store_id, sharedContext)
    const sql = sharedContext.manager as unknown as Sql
    const transitions = await sql.execute(
      `select * from "order_ops_transition" where "order_ops_id" = ? and "deleted_at" is null order by "at", "created_at", "id"`,
      [order_ops.id]
    )
    const notices = await sql.execute(
      `select * from "order_ops_notice" where "order_id" = ? and "store_id" = ? and "deleted_at" is null order by "created_at", "id"`,
      [order_ops.order_id, store_id]
    )
    return {
      order_ops,
      transitions: transitions.map((t: any) => ({
        id: t.id,
        from: t.from_status ?? null,
        to: t.to_status,
        actor_type: t.actor_type,
        actor_id: t.actor_id,
        reason_code: t.reason_code,
        evidence_ref: t.evidence_ref ?? null,
        at: new Date(t.at),
      })),
      notices: notices.map(toNotice),
    }
  }

  /** Orders the sweep should advance now: sweepable status, due, lease free. */
  @InjectManager()
  async listDue(
    input: { limit?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "order_id" from "order_ops"
       where "deleted_at" is null and "status" in (${marks([...SWEEPABLE_STATUSES])})
         and "next_attempt_at" is not null and "next_attempt_at" <= clock_timestamp()
         and ("lease_until" is null or "lease_until" < clock_timestamp())
       order by "next_attempt_at", "id" limit ?`,
      [...SWEEPABLE_STATUSES, bound(input?.limit, 25, 500)]
    )
    return rows.map((r: any) => r.order_id as string)
  }

  /** The given order ids that have no operations row yet (sweep discovery of missed events). */
  @InjectManager()
  async missingOrderIds(
    order_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const ids = [...new Set((order_ids ?? []).map((o) => id(o, "order_id")))]
    if (ids.length === 0) return []
    if (ids.length > 500)
      throw new OrderOpsError("invalid_request", 400, "too many order ids")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "order_id" from "order_ops" where "order_id" in (${marks(ids)}) and "deleted_at" is null`,
      ids
    )
    const known = new Set(rows.map((r: any) => r.order_id))
    return ids.filter((o) => !known.has(o))
  }

  // ----- lease and transitions -------------------------------------------------------

  /** Takes the order's lease (free, expired, or already this owner's). Null when another worker holds it. */
  @InjectManager()
  async acquire(
    input: { order_id: string; owner: string; lease_ms: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderOpsRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const owner = id(input?.owner, "owner")
    const [row] = await sql.execute(
      `update "order_ops" set "lease_owner" = ?, "lease_until" = clock_timestamp() + (? * interval '1 millisecond'), "wake_requested_at" = null, "updated_at" = clock_timestamp()
       where "order_id" = ? and "deleted_at" is null
         and ("lease_until" is null or "lease_until" < clock_timestamp() or "lease_owner" = ?)
       returning *`,
      [
        owner,
        ms(input.lease_ms, "lease_ms", 3_600_000),
        id(input.order_id, "order_id"),
        owner,
      ]
    )
    return row ? toOps(row) : null
  }

  /**
   * Gives the lease back. With `wait`, records why the order did not move
   * and when to look again (`next_attempt_at: null` = only an event or an
   * admin wakes it); `count` adds one to the step's attempts. Returns null
   * when the lease was lost (another worker took it after expiry).
   */
  @InjectManager()
  async release(
    input: {
      order_id: string
      owner: string
      wait?: {
        reason: string
        next_attempt_at: Date | null
        count: boolean
        /** The status the waiting worker saw; the wait is dropped when it moved meanwhile. */
        status: OrderOpsStatus
      }
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderOpsRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const sets = [
      `"lease_owner" = null`,
      `"lease_until" = null`,
      `"wake_requested_at" = null`,
    ]
    const params: unknown[] = []
    if (input?.wait) {
      // A concurrent admin transition (which does not need the lease) wrote
      // its own reason, due time and attempts: never overwrite them.
      if (!ORDER_OPS_STATUSES.includes(input.wait.status))
        throw new OrderOpsError("invalid_request", 400, "status is invalid")
      const st = input.wait.status
      sets.push(
        `"last_reason" = case when "status" = ? then ? else "last_reason" end`,
        // An event that woke the order while the lease was held (it ran
        // after this worker read the state) keeps it due now (B115-03).
        `"next_attempt_at" = case when "status" = ? then (case when "wake_requested_at" is not null then clock_timestamp() else ?::timestamptz end) else "next_attempt_at" end`
      )
      params.push(st, reason(input.wait.reason), st, input.wait.next_attempt_at)
      if (input.wait.count) {
        sets.push(
          `"attempts" = case when "status" = ? then "attempts" + 1 else "attempts" end`
        )
        params.push(st)
      }
    }
    const [row] = await sql.execute(
      `update "order_ops" set ${sets.join(", ")}, "updated_at" = clock_timestamp()
       where "order_id" = ? and "lease_owner" = ? and "deleted_at" is null returning *`,
      [...params, id(input?.order_id, "order_id"), id(input.owner, "owner")]
    )
    return row ? toOps(row) : null
  }

  /**
   * Moves the order along `path` (one or more steps) in one transaction.
   * Refuses when the current status is not `expected_from` (409
   * `state_changed`), when `owner` is given and no longer holds the lease
   * (409 `lease_lost`), on a step the frozen table or the recorded state
   * forbids (409 `invalid_transition`), and on an admin-only step for a
   * non-admin actor (403 `admin_required`). Every step is stored with the
   * same reason and time. The order is due again immediately unless
   * `next_attempt_at` says otherwise.
   */
  @InjectManager()
  async transition(
    input: {
      order_id: string
      store_id?: string
      expected_from: OrderOpsStatus
      path: OrderOpsStatus[]
      actor: Actor
      reason_code: string
      evidence_ref?: string | null
      owner?: string | null
      next_attempt_at?: Date | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderOpsRow> {
    return this.transition_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async transition_(
    input: Parameters<OrderOpsModuleService["transition"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderOpsRow> {
    const actor = actorOf(input?.actor)
    const reason_code = reason(input.reason_code)
    const evidence_ref =
      input.evidence_ref == null ? null : id(input.evidence_ref, "evidence_ref")
    if (
      !Array.isArray(input.path) ||
      input.path.length < 1 ||
      input.path.length > 4
    )
      throw new OrderOpsError("invalid_request", 400, "path is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    const params: unknown[] = [id(input.order_id, "order_id")]
    let scope = ""
    if (input.store_id !== undefined) {
      scope = ` and "store_id" = ?`
      params.push(id(input.store_id, "store_id"))
    }
    const [raw] = await sql.execute(
      `select * from "order_ops" where "order_id" = ?${scope} and "deleted_at" is null for update`,
      params
    )
    if (!raw) throw notFound()
    const row = toOps(raw)
    if (input.owner != null && row.lease_owner !== input.owner)
      throw new OrderOpsError(
        "lease_lost",
        409,
        "another worker holds this order"
      )
    if (row.status !== input.expected_from)
      throw new OrderOpsError(
        "state_changed",
        409,
        "the order's status changed meanwhile"
      )
    let from = row.status
    let recorded = row.recorded_status
    const steps: TransitionStep[] = []
    for (const to of input.path) {
      if (ORDER_OPS.requiresAdmin(from, to) && actor.type !== "admin")
        throw new OrderOpsError(
          "admin_required",
          403,
          "only an admin user can make this change"
        )
      try {
        ORDER_OPS.assertTransition(from, to, { recorded })
      } catch (e) {
        if (e instanceof InvalidTransitionError)
          throw new OrderOpsError("invalid_transition", 409, e.message)
        throw e
      }
      recorded = SIDE_STATES.has(to) ? from : null
      steps.push({ from, to, actor, reason_code, evidence_ref })
      from = to
    }
    await this.insertTransition(sql, row, steps)
    // Side and terminal states are not swept: only an event or an admin wakes them.
    const parked = !SWEEPABLE_STATUSES.includes(from)
    const nextSql =
      parked || input.next_attempt_at === null
        ? "null"
        : input.next_attempt_at === undefined
          ? "clock_timestamp()"
          : "?"
    const [updated] = await sql.execute(
      `update "order_ops" set "status" = ?, "recorded_status" = ?, "attempts" = 0, "last_reason" = ?,
         "status_changed_at" = clock_timestamp(), "next_attempt_at" = ${nextSql}, "updated_at" = clock_timestamp()
       where "id" = ? returning *`,
      [
        from,
        recorded,
        reason_code,
        ...(nextSql === "?" ? [input.next_attempt_at] : []),
        row.id,
      ]
    )
    return toOps(updated)
  }

  private async insertTransition(
    sql: Sql,
    row: OrderOpsRow,
    steps: TransitionStep[]
  ) {
    for (const s of steps) {
      await sql.execute(
        `insert into "order_ops_transition" ("id", "order_ops_id", "order_id", "from_status", "to_status", "actor_type", "actor_id", "reason_code", "evidence_ref", "at", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, now(), clock_timestamp(), clock_timestamp())`,
        [
          generateEntityId(undefined, "ordtr"),
          row.id,
          row.order_id,
          s.from,
          s.to,
          s.actor.type,
          s.actor.id,
          s.reason_code,
          s.evidence_ref,
        ]
      )
    }
  }

  // ----- notices ---------------------------------------------------------------------

  /** Creates the notices that do not exist yet (unique dedupe key). Returns the ids created. */
  @InjectManager()
  async ensureNotices(
    notices: NoticeInput[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    if (!Array.isArray(notices) || notices.length > 200)
      throw new OrderOpsError("invalid_request", 400, "notices are invalid")
    const sql = sharedContext.manager as unknown as Sql
    const created: string[] = []
    for (const n of notices) {
      if (!NOTICE_KINDS.includes(n?.kind))
        throw new OrderOpsError("invalid_request", 400, "kind is invalid")
      const input = {
        order_id: id(n.order_id, "order_id"),
        store_id: id(n.store_id, "store_id"),
        kind: n.kind,
        subject_ref: id(n.subject_ref, "subject_ref"),
      }
      const rows = await sql.execute(
        `insert into "order_ops_notice" ("id", "order_id", "store_id", "kind", "subject_ref", "dedupe_key", "status", "attempts", "next_attempt_at", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, ?, 'pending', 0, clock_timestamp(), clock_timestamp(), clock_timestamp())
         on conflict ("dedupe_key") where "deleted_at" is null do nothing returning "id"`,
        [
          generateEntityId(undefined, "ordntc"),
          input.order_id,
          input.store_id,
          input.kind,
          input.subject_ref,
          noticeDedupeKey(input),
        ]
      )
      if (rows[0]) created.push(rows[0].id)
    }
    return created
  }

  @InjectManager()
  async getNotice(
    notice_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<NoticeRow> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "order_ops_notice" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id(notice_id, "notice_id"), id(store_id, "store_id")]
    )
    if (!row) throw notFound()
    return toNotice(row)
  }

  /** Pending notices that are due (optionally of one order), oldest first. */
  @InjectManager()
  async listDueNotices(
    input: { limit?: number; order_id?: string } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const sql = sharedContext.manager as unknown as Sql
    const params: unknown[] = []
    let byOrder = ""
    if (input?.order_id !== undefined) {
      byOrder = ` and "order_id" = ?`
      params.push(id(input.order_id, "order_id"))
    }
    const rows = await sql.execute(
      `select "id" from "order_ops_notice" where "deleted_at" is null and "status" = 'pending'
         and ("next_attempt_at" is null or "next_attempt_at" <= clock_timestamp())${byOrder}
       order by "next_attempt_at" nulls first, "id" limit ?`,
      [...params, bound(input?.limit, 25, 500)]
    )
    return rows.map((r: any) => r.id as string)
  }

  /** Notices left in `sending` by a crashed sender (lease expired). */
  @InjectManager()
  async listExpiredNotices(
    input: { limit?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<NoticeRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "order_ops_notice" where "deleted_at" is null and "status" = 'sending'
         and "lease_until" < clock_timestamp() order by "lease_until", "id" limit ?`,
      [bound(input?.limit, 25, 500)]
    )
    return rows.map(toNotice)
  }

  /**
   * Claims a due pending notice for one send attempt: status `sending`
   * (committed before the provider call), attempt + 1, governance key
   * `notice:<id>:attempt:<n>`. Null when it is not due, not pending or
   * another sender holds it.
   */
  @InjectManager()
  async claimNotice(
    input: { notice_id: string; lease_ms: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<NoticeRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "order_ops_notice" set "status" = 'sending', "attempts" = "attempts" + 1,
         "governance_key" = 'notice:' || "id" || ':attempt:' || ("attempts" + 1),
         "lease_until" = clock_timestamp() + (? * interval '1 millisecond'), "next_attempt_at" = null, "updated_at" = clock_timestamp()
       where "id" = ? and "deleted_at" is null and "status" = 'pending'
         and ("next_attempt_at" is null or "next_attempt_at" <= clock_timestamp())
       returning *`,
      [
        ms(input?.lease_ms, "lease_ms", 3_600_000),
        id(input.notice_id, "notice_id"),
      ]
    )
    return row ? toNotice(row) : null
  }

  /**
   * Records the outcome of the attempt this sender claimed (conditional on
   * `sending` and the attempt number, so a stale sender changes nothing).
   * `pending` with `next_attempt_at` schedules a retry. With
   * `expired: true` only a row whose lease already expired is changed (the
   * crash sweep). Returns null when the attempt is no longer this caller's.
   */
  @InjectManager()
  async finishNotice(
    input: {
      notice_id: string
      attempt: number
      status: Exclude<NoticeStatus, "sending">
      reason: string
      next_attempt_at?: Date | null
      approval_request_id?: string | null
      effect_mode?: "live" | "simulation" | null
      expired?: boolean
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<NoticeRow | null> {
    if (
      !NOTICE_STATUSES.includes(input?.status) ||
      (input.status as string) === "sending"
    )
      throw new OrderOpsError("invalid_request", 400, "status is invalid")
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "order_ops_notice" set "status" = ?, "last_reason" = ?, "lease_until" = null,
         "next_attempt_at" = ?, "approval_request_id" = coalesce(?, "approval_request_id"),
         "effect_mode" = coalesce(?, "effect_mode"),
         "sent_at" = case when ? = 'sent' then clock_timestamp() else "sent_at" end, "updated_at" = clock_timestamp()
       where "id" = ? and "status" = 'sending' and "attempts" = ? and "deleted_at" is null
         ${input.expired ? `and "lease_until" < clock_timestamp()` : ""}
       returning *`,
      [
        input.status,
        reason(input.reason),
        input.status === "pending"
          ? (input.next_attempt_at ?? new Date())
          : null,
        input.approval_request_id == null
          ? null
          : id(input.approval_request_id, "approval_request_id"),
        input.effect_mode ?? null,
        input.status,
        id(input.notice_id, "notice_id"),
        ms(input.attempt, "attempt", 1000),
      ]
    )
    return row ? toNotice(row) : null
  }

  /**
   * Admin: puts a denied, awaiting-approval or failed notice back to
   * pending (due now). `uncertain` and `sent` are never requeued: the
   * customer may already have the message.
   */
  @InjectManager()
  async requeueNotice(
    input: { notice_id: string; store_id: string; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<NoticeRow> {
    const actor = actorOf(input?.actor)
    if (actor.type !== "admin")
      throw new OrderOpsError(
        "admin_required",
        403,
        "only an admin user can requeue a notice"
      )
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "order_ops_notice" set "status" = 'pending', "next_attempt_at" = clock_timestamp(),
         "last_reason" = 'requeued_by_admin', "updated_at" = clock_timestamp()
       where "id" = ? and "store_id" = ? and "deleted_at" is null and "status" in ('denied', 'awaiting_approval', 'failed')
       returning *`,
      [id(input.notice_id, "notice_id"), id(input.store_id, "store_id")]
    )
    if (row) return toNotice(row)
    const current = await this.getNotice(
      input.notice_id,
      input.store_id,
      sharedContext
    )
    if (current.status === "pending") return current
    throw new OrderOpsError(
      "invalid_state",
      409,
      `a ${current.status} notice cannot be requeued`
    )
  }

  // ----- job leases ------------------------------------------------------------------

  /** True when this owner now holds the named job's lease. */
  @InjectManager()
  async acquireJobLease(
    input: { name: string; owner: string; ttl_ms: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "order_ops_job_lease" ("id", "lease_owner", "lease_until", "created_at", "updated_at")
       values (?, ?, clock_timestamp() + (? * interval '1 millisecond'), clock_timestamp(), clock_timestamp())
       on conflict ("id") do update set "lease_owner" = excluded."lease_owner", "lease_until" = excluded."lease_until", "updated_at" = clock_timestamp()
       where "order_ops_job_lease"."lease_until" is null or "order_ops_job_lease"."lease_until" < clock_timestamp()
       returning "id"`,
      [
        id(input?.name, "name"),
        id(input.owner, "owner"),
        ms(input.ttl_ms, "ttl_ms", 3_600_000),
      ]
    )
    return rows.length === 1
  }

  @InjectManager()
  async releaseJobLease(
    input: { name: string; owner: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "order_ops_job_lease" set "lease_owner" = null, "lease_until" = null, "updated_at" = clock_timestamp()
       where "id" = ? and "lease_owner" = ?`,
      [id(input?.name, "name"), id(input.owner, "owner")]
    )
  }
}

export default OrderOpsModuleService
