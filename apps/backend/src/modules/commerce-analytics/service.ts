import { createHash } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import { ENTRY_KINDS, type EntryKind } from "../../lib/analytics/types"
import { MARKETS, type Market } from "../../lib/validation/types"
import { CommerceAnalyticsError } from "./errors"
import MeasurementEntry from "./models/measurement-entry"
import MeasurementOrderRefund from "./models/measurement-order-refund"
import MeasurementReport from "./models/measurement-report"
import {
  checkEntry,
  checkReport,
  invalid,
  optionalId,
  requireId,
  requireOneOf,
  requireTime,
  SOURCE_NOTE_CODES,
  type EntryRequest,
  type ReportRequest,
  type SourceNoteCode,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type AddEntryInput = EntryRequest
export type StoreReportInput = ReportRequest

export type EntriesAsOfInput = {
  kind: EntryKind
  /** Omitted: every store. */
  store_id?: string | null
  /** Omitted: every line (and entries without a line). */
  order_line_id?: string | null
  at: Date | string
}

export type MeasurementEntryRow = {
  id: string
  kind: EntryKind
  store_id: string | null
  order_id: string | null
  order_line_id: string | null
  value: string
  source_note_code: SourceNoteCode
  entered_by: string
  entered_at: Date
}

export type MeasurementReportRow = {
  id: string
  store_id: string
  market: Market
  period_from: Date
  period_to: Date
  rule_version: string
  generated_at: Date
  body: Record<string, unknown>
}

export type OrderRefundInput = {
  store_id: string
  order_id: string
  gross_refund_minor: string
  expected_previous_gross_minor?: string | null
  /**
   * 4.7.2 (PROPOSED): the order's cumulative shipping refund, VAT included.
   * Omitted (null): the shipping refund stays as recorded.
   */
  shipping_refund_minor?: string | null
  /** The shipping refund the caller saw ("0" without one); 409 when it changed. */
  expected_previous_shipping_minor?: string | null
  idempotency_key: string
  source_note_code: SourceNoteCode
  entered_by: string
  /** The split's per-line `refund_minor` entries (built by the caller). */
  entries: AddEntryInput[]
}

export type OrderRefundRow = {
  id: string
  store_id: string
  order_id: string
  gross_refund_minor: string
  /** null: this request left the shipping refund as it was. */
  shipping_refund_minor: string | null
  idempotency_key: string
  entered_by: string
  entered_at: Date
}

export type OrderRefundResult = {
  refund: OrderRefundRow
  /** Empty on a replay. */
  entries: MeasurementEntryRow[]
  replayed: boolean
}

const AMOUNT = /^(0|[1-9][0-9]{0,11})$/
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_:.-]{8,128}$/

const toOrderRefund = (r: Record<string, any>): OrderRefundRow => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id,
  gross_refund_minor: r.gross_refund_minor,
  shipping_refund_minor: r.shipping_refund_minor ?? null,
  idempotency_key: r.idempotency_key,
  entered_by: r.entered_by,
  entered_at: new Date(r.entered_at),
})

/** Most line IDs bound in one query; longer lists are read in chunks. */
const LINE_CHUNK = 1000

const forbiddenWrite = () =>
  new CommerceAnalyticsError(
    "write_forbidden",
    403,
    "measurement rows are written only through the commerce analytics service"
  )
const reportNotFound = () =>
  new CommerceAnalyticsError(
    "report_not_found",
    404,
    "measurement report not found"
  )

/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw forbiddenWrite()
}

const toEntry = (r: Record<string, any>): MeasurementEntryRow => ({
  id: r.id,
  kind: r.kind,
  store_id: r.store_id ?? null,
  order_id: r.order_id ?? null,
  order_line_id: r.order_line_id ?? null,
  value: r.value,
  source_note_code: r.source_note_code,
  entered_by: r.entered_by,
  entered_at: new Date(r.entered_at),
})
const toReport = (r: Record<string, any>): MeasurementReportRow => ({
  id: r.id,
  store_id: r.store_id,
  market: r.market,
  period_from: new Date(r.period_from),
  period_to: new Date(r.period_to),
  rule_version: r.rule_version,
  generated_at: new Date(r.generated_at),
  body: typeof r.body === "string" ? JSON.parse(r.body) : r.body,
})

/**
 * Commerce analytics storage (product-lifecycle.md section 8.1): values an
 * admin enters and fixed reports. It computes nothing and does not check who
 * is calling; the admin route that wraps `addEntry` must allow signed-in
 * users only and pass that user's ID as `entered_by`.
 *
 * - Entries and reports are append-only; a correction is a new entry and the
 *   newest entry per key (`kind`, `store_id`, `order_line_id`) counts.
 *   `entered_at` rises strictly per key (an advisory lock plus
 *   max(now, last + 1 ms)), and ties still resolve by `id`.
 * - The generated CRUD writers are disabled (they throw `write_forbidden`);
 *   reads stay available.
 */
class CommerceAnalyticsModuleService extends MedusaService({
  MeasurementEntry,
  MeasurementReport,
  MeasurementOrderRefund,
}) {
  // ----- generated writers disabled ------------------------------------------
  createMeasurementEntries = refuse
  updateMeasurementEntries = refuse
  deleteMeasurementEntries = refuse
  softDeleteMeasurementEntries = refuse
  restoreMeasurementEntries = refuse
  createMeasurementReports = refuse
  updateMeasurementReports = refuse
  deleteMeasurementReports = refuse
  softDeleteMeasurementReports = refuse
  restoreMeasurementReports = refuse
  createMeasurementOrderRefunds = refuse
  updateMeasurementOrderRefunds = refuse
  deleteMeasurementOrderRefunds = refuse
  softDeleteMeasurementOrderRefunds = refuse
  restoreMeasurementOrderRefunds = refuse

  // ----- entries ---------------------------------------------------------------

  /** Appends an entry; refuses invalid input with `invalid_data` (400). */
  @InjectManager()
  async addEntry(
    input: AddEntryInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow> {
    return this.addEntry_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async addEntry_(
    input: AddEntryInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow> {
    const v = checkEntry(input)
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `measurement_entry:${v.kind}:${v.store_id ?? ""}:${v.order_line_id ?? ""}`,
    ])
    const last = await sql.execute(
      `select max("entered_at") as "at" from "measurement_entry"
       where "kind" = ? and "store_id" is not distinct from ? and "order_line_id" is not distinct from ?`,
      [v.kind, v.store_id, v.order_line_id]
    )
    const entered_at = nextTime(last[0]?.at)
    const rows = await sql.execute(
      `insert into "measurement_entry" ("id", "kind", "store_id", "order_id", "order_line_id", "value", "source_note_code", "entered_by", "entered_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "ment"),
        v.kind,
        v.store_id,
        v.order_id,
        v.order_line_id,
        v.value,
        v.source_note_code,
        v.entered_by,
        entered_at,
      ]
    )
    return toEntry(rows[0])
  }

  /**
   * Records one order refund of `refund-split-v1` and its per-line
   * `refund_minor` entries in one transaction (commerce-operations.md 4.7.1),
   * under a per-order lock:
   * - the same `idempotency_key` with the same request is a replay: nothing
   *   is written and the stored refund is returned (`replayed: true`);
   * - the same key with another request is 409 `idempotency_key_reused`;
   * - `expected_previous_gross_minor`, when given, must equal the order's
   *   newest recorded refund ("0" without one), else 409
   *   `refund_precondition_failed`, so a late retry never lowers a refund.
   */
  @InjectManager()
  async addOrderRefund(
    input: OrderRefundInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderRefundResult> {
    const store_id = requireId(input?.store_id, "store_id")
    const order_id = requireId(input.order_id, "order_id")
    const entered_by = requireId(input.entered_by, "entered_by")
    if (!AMOUNT.test(String(input.gross_refund_minor)))
      throw invalid("gross_refund_minor must be an amount")
    if (
      input.expected_previous_gross_minor != null &&
      !AMOUNT.test(String(input.expected_previous_gross_minor))
    )
      throw invalid("expected_previous_gross_minor must be an amount")
    for (const f of [
      "shipping_refund_minor",
      "expected_previous_shipping_minor",
    ] as const)
      if (input[f] != null && !AMOUNT.test(String(input[f])))
        throw invalid(`${f} must be an amount`)
    if (
      input.expected_previous_shipping_minor != null &&
      input.shipping_refund_minor == null
    )
      throw invalid(
        "expected_previous_shipping_minor needs shipping_refund_minor"
      )
    if (!IDEMPOTENCY_KEY.test(String(input.idempotency_key)))
      throw invalid("idempotency_key must be 8-128 letters, digits, _ : . -")
    requireOneOf(input.source_note_code, SOURCE_NOTE_CODES, "source_note_code")
    for (const e of input.entries) {
      checkEntry(e)
      if (
        e.kind !== "refund_minor" ||
        e.store_id !== store_id ||
        e.order_id !== order_id ||
        e.entered_by !== entered_by
      )
        throw invalid("entries must be this order's refund_minor entries")
    }
    return this.addOrderRefund_(
      { ...input, store_id, order_id, entered_by },
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async addOrderRefund_(
    input: OrderRefundInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderRefundResult> {
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `measurement_order_refund:${input.store_id}:${input.order_id}`,
    ])
    const hash = createHash("sha256")
      .update(
        JSON.stringify([
          input.order_id,
          String(input.gross_refund_minor),
          input.expected_previous_gross_minor ?? null,
          input.source_note_code,
          // Only with shipping, so a request stored before 4.7.2 replays.
          ...(input.shipping_refund_minor != null
            ? [
                String(input.shipping_refund_minor),
                input.expected_previous_shipping_minor ?? null,
              ]
            : []),
        ])
      )
      .digest("hex")
    const same = await sql.execute(
      `select * from "measurement_order_refund" where "store_id" = ? and "idempotency_key" = ? and "deleted_at" is null`,
      [input.store_id, input.idempotency_key]
    )
    if (same.length) {
      if (same[0].request_hash !== hash)
        throw new CommerceAnalyticsError(
          "idempotency_key_reused",
          409,
          "this idempotency key was used for another request"
        )
      return { refund: toOrderRefund(same[0]), entries: [], replayed: true }
    }
    const last = await sql.execute(
      `select "gross_refund_minor" from "measurement_order_refund" where "store_id" = ? and "order_id" = ? and "deleted_at" is null order by "entered_at" desc, "id" desc limit 1`,
      [input.store_id, input.order_id]
    )
    const previous = last[0]?.gross_refund_minor ?? "0"
    if (
      input.expected_previous_gross_minor != null &&
      String(input.expected_previous_gross_minor) !== previous
    )
      throw new CommerceAnalyticsError(
        "refund_precondition_failed",
        409,
        `the order's recorded refund is ${previous}, not the expected amount`
      )
    if (input.expected_previous_shipping_minor != null) {
      const ship = await sql.execute(
        `select "shipping_refund_minor" from "measurement_order_refund" where "store_id" = ? and "order_id" = ? and "shipping_refund_minor" is not null and "deleted_at" is null order by "entered_at" desc, "id" desc limit 1`,
        [input.store_id, input.order_id]
      )
      const prev_ship = ship[0]?.shipping_refund_minor ?? "0"
      if (String(input.expected_previous_shipping_minor) !== prev_ship)
        throw new CommerceAnalyticsError(
          "refund_precondition_failed",
          409,
          `the order's recorded shipping refund is ${prev_ship}, not the expected amount`
        )
    }
    const rows = await sql.execute(
      `insert into "measurement_order_refund" ("id", "store_id", "order_id", "gross_refund_minor", "shipping_refund_minor", "idempotency_key", "request_hash", "source_note_code", "entered_by", "entered_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "mordref"),
        input.store_id,
        input.order_id,
        String(input.gross_refund_minor),
        input.shipping_refund_minor == null
          ? null
          : String(input.shipping_refund_minor),
        input.idempotency_key,
        hash,
        input.source_note_code,
        input.entered_by,
        new Date(),
      ]
    )
    const entries: MeasurementEntryRow[] = []
    for (const e of input.entries)
      entries.push(await this.addEntry_(e, sharedContext))
    return { refund: toOrderRefund(rows[0]), entries, replayed: false }
  }

  /**
   * Appends several entries in one transaction (all or none), in the given
   * order; used by the order refund split (commerce-operations.md 4.7.1).
   * Every input is checked before the first insert.
   */
  @InjectManager()
  async addEntries(
    inputs: AddEntryInput[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow[]> {
    for (const input of inputs) checkEntry(input)
    return this.addEntries_(inputs, sharedContext)
  }

  @InjectTransactionManager()
  protected async addEntries_(
    inputs: AddEntryInput[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow[]> {
    const out: MeasurementEntryRow[] = []
    for (const input of inputs)
      out.push(await this.addEntry_(input, sharedContext))
    return out
  }

  /**
   * The newest entry per key (`store_id`, `order_line_id`) of one kind with
   * `entered_at <= at`; ties by `id`. `store_id` and `order_line_id` narrow
   * the keys when given.
   */
  @InjectManager()
  async entriesAsOf(
    input: EntriesAsOfInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow[]> {
    if (input === null || typeof input !== "object")
      throw invalid("query is invalid")
    const kind = requireOneOf(input.kind, ENTRY_KINDS, "kind")
    const at = requireTime(input.at, "at")
    const where = [`"deleted_at" is null`, `"kind" = ?`, `"entered_at" <= ?`]
    const params: unknown[] = [kind, at]
    const store_id = optionalId(input.store_id, "store_id")
    if (store_id !== null) {
      where.push(`"store_id" = ?`)
      params.push(store_id)
    }
    const order_line_id = optionalId(input.order_line_id, "order_line_id")
    if (order_line_id !== null) {
      where.push(`"order_line_id" = ?`)
      params.push(order_line_id)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("store_id", "order_line_id") * from "measurement_entry"
       where ${where.join(" and ")}
       order by "store_id", "order_line_id", "entered_at" desc, "id" desc`,
      params
    )
    return rows.map(toEntry)
  }

  /** The newest `refunds_checked_until` date (`YYYY-MM-DD`) of a store, or null. */
  @InjectManager()
  async refundsCheckedUntil(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string | null> {
    requireId(store_id, "store_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "value" from "measurement_entry"
       where "deleted_at" is null and "kind" = 'refunds_checked_until' and "store_id" = ?
       order by "entered_at" desc, "id" desc limit 1`,
      [store_id]
    )
    return rows[0]?.value ?? null
  }

  /**
   * Every `refund_minor` entry of those order lines, corrections included,
   * by line, then oldest first.
   */
  @InjectManager()
  async refundsForLines(
    order_line_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementEntryRow[]> {
    if (!Array.isArray(order_line_ids))
      throw invalid("order_line_ids is invalid")
    const ids = [
      ...new Set(order_line_ids.map((id) => requireId(id, "order_line_id"))),
    ]
    const sql = sharedContext.manager as unknown as Sql
    const out: MeasurementEntryRow[] = []
    for (let i = 0; i < ids.length; i += LINE_CHUNK) {
      const chunk = ids.slice(i, i + LINE_CHUNK)
      const rows = await sql.execute(
        `select * from "measurement_entry"
         where "deleted_at" is null and "kind" = 'refund_minor'
           and "order_line_id" in (${chunk.map(() => "?").join(", ")})`,
        chunk
      )
      out.push(...rows.map(toEntry))
    }
    return out.sort(
      (a, b) =>
        cmp(a.order_line_id ?? "", b.order_line_id ?? "") ||
        a.entered_at.getTime() - b.entered_at.getTime() ||
        cmp(a.id, b.id)
    )
  }

  // ----- reports ---------------------------------------------------------------

  /**
   * Stores a report; `generated_at` is the time of storing. Refuses a body
   * with an order, cart or customer identifier key at any depth
   * (`report_contains_identifier`, 400) and other invalid input
   * (`invalid_data`, 400).
   */
  @InjectManager()
  async storeReport(
    input: StoreReportInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementReportRow> {
    const v = checkReport(input)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "measurement_report" ("id", "store_id", "market", "period_from", "period_to", "rule_version", "generated_at", "body")
       values (?, ?, ?, ?, ?, ?, clock_timestamp(), ?::jsonb) returning *`,
      [
        generateEntityId(undefined, "mrep"),
        v.store_id,
        v.market,
        v.period_from,
        v.period_to,
        v.rule_version,
        JSON.stringify(v.body),
      ]
    )
    return toReport(rows[0])
  }

  /** One report; `report_not_found` (404) for an unknown ID. */
  @InjectManager()
  async getReport(
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementReportRow> {
    requireId(id, "id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "measurement_report" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    if (!rows[0]) throw reportNotFound()
    return toReport(rows[0])
  }

  /** Reports, newest first; filters apply when given. At most 100 a page. */
  @InjectManager()
  async listReports(
    filter: { store_id?: string; market?: Market } = {},
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MeasurementReportRow[]> {
    const where = [`"deleted_at" is null`]
    const params: unknown[] = []
    if (filter?.store_id !== undefined) {
      where.push(`"store_id" = ?`)
      params.push(requireId(filter.store_id, "store_id"))
    }
    if (filter?.market !== undefined) {
      where.push(`"market" = ?`)
      params.push(requireOneOf(filter.market, MARKETS, "market"))
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50) || 1, 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0) || 0, 0)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "measurement_report" where ${where.join(" and ")}
       order by "generated_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return rows.map(toReport)
  }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Strictly after the previous row of the same key, never in the past. */
function nextTime(previous: unknown): Date {
  const now = Date.now()
  return new Date(
    previous ? Math.max(now, new Date(previous as string).getTime() + 1) : now
  )
}

export default CommerceAnalyticsModuleService
