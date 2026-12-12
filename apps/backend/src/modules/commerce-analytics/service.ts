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
import MeasurementReport from "./models/measurement-report"
import {
  checkEntry,
  checkReport,
  invalid,
  optionalId,
  requireId,
  requireOneOf,
  requireTime,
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
