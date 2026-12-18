import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  ENTRY_KINDS,
  ENTRY_STATUSES,
  FinanceError,
  PROVIDER_REFUND_REF_PREFIX,
  RECON_RULE_VERSION,
  checkCorrection,
  checkEntryInput,
  checkProgression,
  discrepancyDedupeKey,
  orderTotals,
  reconcileOrder,
  requireId,
  sameEntry,
  toDate,
  type AcceptedSupplierOrder,
  type ProviderRefundFact,
  type CheckedEntry,
  type CorrectionInput,
  type Discrepancy,
  type EntryInput,
  type EntryKind,
  type EntryStatus,
  type FactsReason,
  type LedgerEntry,
  type MedusaPaymentFacts,
  type OrderTotals,
  type ProgressInput,
} from "../../lib/finance"
import FinancialEntry from "./models/financial-entry"
import ReconciliationDiscrepancy from "./models/reconciliation-discrepancy"
import ReconciliationRun from "./models/reconciliation-run"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

/** Most entries one export returns; a wider range is refused (narrow the period). */
export const EXPORT_MAX_ROWS = 10000
/** Most orders one reconciliation run covers. */
export const RECON_MAX_ORDERS = 500

export type EntryFilter = {
  store_id: string
  order_id?: string
  supplier_order_id?: string
  kind?: EntryKind
  status?: EntryStatus
  from?: Date | string
  to?: Date | string
  limit?: number
  offset?: number
}

export type ReconOrderFacts = {
  order_id: string
  facts: MedusaPaymentFacts | null
  facts_reason?: FactsReason | null
  supplier_orders: AcceptedSupplierOrder[] | null
  /** Succeeded post-purchase refunds; null/absent = source not read (AG-009-08). */
  provider_refunds?: ProviderRefundFact[] | null
}

/**
 * Malformed post-purchase refund facts mark only that order as not read
 * (null, so its provider check is reported partial), never the whole store
 * run (IR-W2-68 L1). Money exact: any doubt means not read.
 */
function checkProviderRefunds(
  list: ProviderRefundFact[] | null | undefined
): ProviderRefundFact[] | null {
  if (list === null || list === undefined) return null
  if (!Array.isArray(list)) return null
  for (const p of list) {
    const ok =
      typeof p?.refund_request_id === "string" &&
      p.refund_request_id.length > 0 &&
      typeof p.source_ref === "string" &&
      p.source_ref.startsWith(PROVIDER_REFUND_REF_PREFIX) &&
      p.source_ref.length > PROVIDER_REFUND_REF_PREFIX.length &&
      typeof p.currency === "string" &&
      /^[a-z]{3}$/.test(p.currency) &&
      Number.isSafeInteger(p.amount_minor) &&
      p.amount_minor > 0
    if (!ok) return null
  }
  return list
}

export type RunReconciliationInput = {
  store_id: string
  from: Date | string
  to: Date | string
  started_at: Date | string
  created_by: string
  orders: ReconOrderFacts[]
}

export type RunRow = {
  id: string
  store_id: string
  period_from: Date
  period_to: Date
  started_at: Date
  finished_at: Date
  rule_version: string
  summary: Record<string, unknown>
  created_by: string
}

export type DiscrepancyRow = Omit<Discrepancy, "details"> & {
  id: string
  run_id: string
  store_id: string
  dedupe_key: string
  details: Record<string, unknown>
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null
  const n = Number(v)
  if (!Number.isSafeInteger(n))
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "ledger: stored amount is not a safe integer"
    )
  return n
}
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : (v ?? {}))
const raw = (n: number | null) =>
  n === null ? null : JSON.stringify({ value: String(n), precision: 20 })

const toEntry = (r: Record<string, any>): LedgerEntry => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id ?? null,
  supplier_order_id: r.supplier_order_id ?? null,
  refund_request_id: r.refund_request_id ?? null,
  kind: r.kind,
  amount_minor: num(r.amount_minor) as number,
  currency: r.currency,
  status: r.status,
  source: r.source,
  source_ref: r.source_ref,
  idempotency_key: r.idempotency_key,
  corrects_entry_id: r.corrects_entry_id ?? null,
  occurred_at: new Date(r.occurred_at),
  recorded_at: new Date(r.recorded_at),
  recorded_by: r.recorded_by,
})
const toRun = (r: Record<string, any>): RunRow => ({
  id: r.id,
  store_id: r.store_id,
  period_from: new Date(r.period_from),
  period_to: new Date(r.period_to),
  started_at: new Date(r.started_at),
  finished_at: new Date(r.finished_at),
  rule_version: r.rule_version,
  summary: json(r.summary),
  created_by: r.created_by,
})
const toDiscrepancy = (r: Record<string, any>): DiscrepancyRow => ({
  id: r.id,
  run_id: r.run_id,
  store_id: r.store_id,
  order_id: r.order_id ?? null,
  code: r.code,
  ref: r.ref,
  expected_minor: num(r.expected_minor),
  actual_minor: num(r.actual_minor),
  currency: r.currency ?? null,
  details: json(r.details),
  dedupe_key: r.dedupe_key,
})

const conflict = () =>
  new FinanceError(
    "idempotency_conflict",
    409,
    "this idempotency_key was already used for a different entry"
  )

/** Every generated writer name; none of them exists on this service. */
export const REMOVED_WRITERS = [
  "FinancialEntries",
  "ReconciliationRuns",
  "ReconciliationDiscrepancies",
].flatMap((m) =>
  ["create", "update", "upsert", "delete", "softDelete", "restore"].map(
    (v) => `${v}${m}`
  )
)

/**
 * Finance ledger storage (commerce-operations.md 4.7, D-041). Not an
 * accounting system: Medusa stays the truth for customer money, and the
 * ledger holds supplier-side money, fees, chargebacks, corrections and
 * references to Medusa facts so reconciliation can compare them.
 *
 * - Insert only. The generated create/update/delete/restore writers are
 *   removed from the instance; the only writers are `record`, `correct`,
 *   `progress` and `runReconciliation`, which insert rows.
 * - Idempotent on `idempotency_key`: a repeat with the same content returns
 *   the first row (`created: false`); different content is 409.
 * - A correction locks the corrected row first, so concurrent corrections of
 *   one entry are checked one after another.
 * - Idempotency keys are global, not per store: callers put the store (and
 *   the source object) in the key, e.g. `<store_id>:supplier_cost:<so_id>:v1`.
 * - The service does not check who calls; routes allow admin users only.
 */
class FinanceLedgerModuleService extends MedusaService({
  FinancialEntry,
  ReconciliationRun,
  ReconciliationDiscrepancy,
}) {
  constructor(...args: any[]) {
    super(...args)
    for (const name of REMOVED_WRITERS) {
      Object.defineProperty(this, name, { value: undefined, enumerable: false })
    }
  }

  // ----- entries -------------------------------------------------------------

  /** Records one non-correction entry. */
  @InjectManager()
  async record(
    input: EntryInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    return this.record_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async record_(
    input: EntryInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    if ((input as { kind?: string } | undefined)?.kind === "correction")
      throw new FinanceError(
        "invalid_request",
        400,
        "use correct() for corrections"
      )
    const wanted = checkEntryInput(input)
    const sql = sharedContext.transactionManager as unknown as Sql
    return this.insertIdempotent(sql, wanted)
  }

  /** Records a correction of an entry of the same store (404 otherwise). */
  @InjectManager()
  async correct(
    input: CorrectionInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    return this.correct_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async correct_(
    input: CorrectionInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const target = await this.lockEntry(
      sql,
      input?.corrects_entry_id,
      input?.store_id
    )
    const repeat = await this.byKey(sql, input?.idempotency_key)
    if (repeat) {
      // Compare with the request as it was first checked: only the
      // corrections recorded before it (B114-02: later ones could make a
      // valid retry look superseded or sign-flipping). Corrections of one
      // entry are serialised by the row lock and recorded_at is
      // clock_timestamp() at insert, so each later correction's recorded_at
      // is strictly greater. Compared in SQL at microsecond precision
      // (IR-W2-106 L1: a millisecond JS Date compare tied two corrections in
      // the same ms and dropped the earlier one).
      const before = await this.correctionsOf(sql, target.id, repeat.id)
      if (!sameEntry(repeat, checkCorrection(target, before, input)))
        throw conflict()
      return { entry: repeat, created: false }
    }
    const existing = await this.correctionsOf(sql, target.id)
    const wanted = checkCorrection(target, existing, input)
    return this.insertIdempotent(sql, wanted)
  }

  /**
   * Moves an entry to a later status by new entries only: a new entry with
   * the later status and a correction that brings the old one to zero, in
   * one transaction. Keys: `idempotency_key` and `idempotency_key:supersede`.
   */
  @InjectManager()
  async progress(
    input: ProgressInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    entry: LedgerEntry
    correction: LedgerEntry
    created: boolean
  }> {
    return this.progress_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async progress_(
    input: ProgressInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    entry: LedgerEntry
    correction: LedgerEntry
    created: boolean
  }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const target = await this.lockEntry(sql, input?.entry_id, input?.store_id)
    const repeat = await this.byKey(sql, input?.idempotency_key)
    if (repeat) {
      const correction = await this.byKey(
        sql,
        `${input.idempotency_key}:supersede`
      )
      if (
        !correction ||
        correction.corrects_entry_id !== target.id ||
        repeat.kind !== target.kind ||
        repeat.status !== input.status ||
        repeat.amount_minor !== input.amount_minor
      )
        throw conflict()
      return { entry: repeat, correction, created: false }
    }
    const existing = await this.correctionsOf(sql, target.id)
    const checked = checkProgression(target, existing, input)
    const a = await this.insertIdempotent(sql, checked.entry)
    const b = await this.insertIdempotent(sql, checked.correction)
    if (!a.created || !b.created) throw conflict()
    return { entry: a.entry, correction: b.entry, created: true }
  }

  /** Entries of one store, newest occurrence first, with the total count. */
  @InjectManager()
  async listEntries(
    filter: EntryFilter,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entries: LedgerEntry[]; count: number }> {
    const { where, params } = entryWhere(filter)
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 50), 1), 200)
    const offset = Math.max(Math.trunc(filter.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "financial_entry" where ${where} order by "occurred_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    const count = await sql.execute(
      `select count(*)::int as n from "financial_entry" where ${where}`,
      params
    )
    return { entries: rows.map(toEntry), count: Number(count[0].n) }
  }

  /** All entries of a store and period for the CSV export, oldest first. 400 above EXPORT_MAX_ROWS. */
  @InjectManager()
  async exportEntries(
    filter: { store_id: string; from?: Date | string; to?: Date | string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LedgerEntry[]> {
    const { where, params } = entryWhere(filter)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "financial_entry" where ${where} order by "occurred_at" asc, "id" asc limit ?`,
      [...params, EXPORT_MAX_ROWS + 1]
    )
    if (rows.length > EXPORT_MAX_ROWS)
      throw new FinanceError(
        "range_too_large",
        400,
        `more than ${EXPORT_MAX_ROWS} entries; narrow the period`
      )
    return rows.map(toEntry)
  }

  /** Pure totals over every entry of one order (estimated, pending, confirmed apart). */
  @InjectManager()
  async orderTotals(
    store_id: string,
    order_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OrderTotals[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "financial_entry" where "store_id" = ? and "order_id" = ? and "deleted_at" is null`,
      [requireId(store_id, "store_id"), requireId(order_id, "order_id")]
    )
    return orderTotals(rows.map(toEntry))
  }

  /** Distinct order ids with an entry in the period (bounded). */
  @InjectManager()
  async orderIdsInPeriod(
    filter: { store_id: string; from: Date | string; to: Date | string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const { where, params } = entryWhere(filter)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct "order_id" from "financial_entry" where ${where} and "order_id" is not null order by "order_id" limit ?`,
      [...params, RECON_MAX_ORDERS + 1]
    )
    return rows.map((r) => r.order_id)
  }

  /**
   * Chargeback entries of these orders and the corrections of any entry of
   * these orders (a correction inherits its target's order), every status
   * and period, for the measurement report (4.7.1). Read only.
   */
  @InjectManager()
  async chargebackEntriesForOrders(
    filter: { store_id: string; order_ids: string[] },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LedgerEntry[]> {
    const store_id = requireId(filter?.store_id, "store_id")
    const ids = [
      ...new Set(
        (filter.order_ids ?? []).map((id) => requireId(id, "order_id"))
      ),
    ]
    const sql = sharedContext.manager as unknown as Sql
    const out: LedgerEntry[] = []
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await sql.execute(
        `select * from "financial_entry" where "store_id" = ? and "order_id" in (?) and "kind" in ('chargeback', 'chargeback_reversal', 'correction') and "deleted_at" is null order by "id"`,
        [store_id, ids.slice(i, i + 500)]
      )
      out.push(...rows.map(toEntry))
    }
    return out
  }

  // ----- reconciliation ------------------------------------------------------

  /**
   * Runs `recon-v1` over the given orders with the Medusa facts the workflow
   * read, and stores the run and its discrepancies in one transaction. Reads
   * every entry of each order (all periods). Opening exceptions is the
   * workflow's next step (module isolation).
   */
  @InjectManager()
  async runReconciliation(
    input: RunReconciliationInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ run: RunRow; discrepancies: DiscrepancyRow[] }> {
    return this.runReconciliation_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async runReconciliation_(
    input: RunReconciliationInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ run: RunRow; discrepancies: DiscrepancyRow[] }> {
    const store_id = requireId(input?.store_id, "store_id")
    const from = toDate(input.from, "from")
    const to = toDate(input.to, "to")
    if (from >= to)
      throw new FinanceError("invalid_request", 400, "from must be before to")
    const created_by = requireId(input.created_by, "created_by")
    const started_at = toDate(input.started_at, "started_at")
    if (!Array.isArray(input.orders))
      throw new FinanceError("invalid_request", 400, "orders are required")
    if (input.orders.length > RECON_MAX_ORDERS)
      throw new FinanceError(
        "scope_too_large",
        400,
        `more than ${RECON_MAX_ORDERS} orders; narrow the period`
      )
    const sql = sharedContext.transactionManager as unknown as Sql
    const ids = input.orders.map((o) => requireId(o?.order_id, "order_id"))
    if (new Set(ids).size !== ids.length)
      throw new FinanceError(
        "invalid_request",
        400,
        "orders must not list the same order twice"
      )
    const rows = ids.length
      ? await sql.execute(
          `select * from "financial_entry" where "store_id" = ? and "order_id" in (?) and "deleted_at" is null`,
          [store_id, ids]
        )
      : []
    const entries = rows.map(toEntry)
    const found: Discrepancy[] = []
    for (const o of [...input.orders].sort((a, b) =>
      a.order_id < b.order_id ? -1 : 1
    )) {
      if (o.facts && o.facts.order_id !== o.order_id)
        throw new FinanceError(
          "invalid_request",
          400,
          "facts belong to another order"
        )
      found.push(
        ...reconcileOrder({
          order_id: o.order_id,
          entries: entries.filter((e) => e.order_id === o.order_id),
          facts: o.facts,
          facts_reason: o.facts_reason ?? null,
          supplier_orders: o.supplier_orders,
          provider_refunds: checkProviderRefunds(o.provider_refunds),
        })
      )
    }
    const by_code: Record<string, number> = {}
    for (const x of found) by_code[x.code] = (by_code[x.code] ?? 0) + 1
    const summary = {
      orders: ids.length,
      entries: entries.length,
      discrepancies: found.length,
      by_code,
      supplier_cost_check: input.orders.every((o) => o.supplier_orders === null)
        ? "not_run_no_source"
        : input.orders.some((o) => o.supplier_orders === null)
          ? "partial"
          : "run",
      provider_refund_check: input.orders.every(
        (o) => checkProviderRefunds(o.provider_refunds) === null
      )
        ? "not_run_no_source"
        : input.orders.some(
              (o) => checkProviderRefunds(o.provider_refunds) === null
            )
          ? "partial"
          : "run",
      medusa: "read_only_reference",
    }
    const runRows = await sql.execute(
      `insert into "reconciliation_run" ("id", "store_id", "period_from", "period_to", "started_at", "finished_at", "rule_version", "summary", "created_by")
       values (?, ?, ?, ?, ?, clock_timestamp(), ?, ?::jsonb, ?) returning *`,
      [
        generateEntityId(undefined, "recrun"),
        store_id,
        from,
        to,
        started_at,
        RECON_RULE_VERSION,
        JSON.stringify(summary),
        created_by,
      ]
    )
    const run = toRun(runRows[0])
    const discrepancies: DiscrepancyRow[] = []
    for (const x of found) {
      const r = await sql.execute(
        `insert into "reconciliation_discrepancy" ("id", "run_id", "store_id", "order_id", "code", "ref", "expected_minor", "raw_expected_minor", "actual_minor", "raw_actual_minor", "currency", "details", "dedupe_key")
         values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, ?, ?::jsonb, ?) returning *`,
        [
          generateEntityId(undefined, "recdis"),
          run.id,
          store_id,
          x.order_id,
          x.code,
          x.ref,
          x.expected_minor,
          raw(x.expected_minor),
          x.actual_minor,
          raw(x.actual_minor),
          x.currency,
          JSON.stringify(x.details),
          discrepancyDedupeKey(store_id, x),
        ]
      )
      discrepancies.push(toDiscrepancy(r[0]))
    }
    return { run, discrepancies }
  }

  /** A run with its discrepancies; 404 outside the given store. */
  @InjectManager()
  async getRun(
    id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RunRow & { discrepancies: DiscrepancyRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "reconciliation_run" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!rows[0])
      throw new FinanceError(
        "run_not_found",
        404,
        "reconciliation run not found"
      )
    const d = await sql.execute(
      `select * from "reconciliation_discrepancy" where "run_id" = ? and "deleted_at" is null order by "order_id" asc nulls first, "code" asc, "ref" asc`,
      [id]
    )
    return { ...toRun(rows[0]), discrepancies: d.map(toDiscrepancy) }
  }

  // ----- helpers -------------------------------------------------------------

  private async insertIdempotent(
    sql: Sql,
    w: CheckedEntry
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    const rows = await sql.execute(
      `insert into "financial_entry" ("id", "store_id", "order_id", "supplier_order_id", "refund_request_id", "kind", "amount_minor", "raw_amount_minor", "currency", "status", "source", "source_ref", "idempotency_key", "corrects_entry_id", "occurred_at", "recorded_at", "recorded_by")
       values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, ?, ?, clock_timestamp(), ?)
       on conflict ("idempotency_key") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "fent"),
        w.store_id,
        w.order_id,
        w.supplier_order_id,
        w.refund_request_id,
        w.kind,
        w.amount_minor,
        raw(w.amount_minor),
        w.currency,
        w.status,
        w.source,
        w.source_ref,
        w.idempotency_key,
        w.corrects_entry_id,
        w.occurred_at,
        w.recorded_by,
      ]
    )
    if (rows[0]) return { entry: toEntry(rows[0]), created: true }
    const existing = await this.byKey(sql, w.idempotency_key)
    if (!existing || !sameEntry(existing, w)) throw conflict()
    return { entry: existing, created: false }
  }

  private async byKey(sql: Sql, key: unknown): Promise<LedgerEntry | null> {
    if (typeof key !== "string") return null
    const rows = await sql.execute(
      `select * from "financial_entry" where "idempotency_key" = ?`,
      [key]
    )
    return rows[0] ? toEntry(rows[0]) : null
  }

  private async lockEntry(
    sql: Sql,
    id: unknown,
    store_id: unknown
  ): Promise<LedgerEntry> {
    const rows = await sql.execute(
      `select * from "financial_entry" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [requireId(id, "entry_id"), requireId(store_id, "store_id")]
    )
    if (!rows[0])
      throw new FinanceError("entry_not_found", 404, "entry not found")
    return toEntry(rows[0])
  }

  /**
   * Live corrections of an entry; with `before_id`, only those recorded
   * strictly before that entry (microsecond timestamps compared in SQL).
   */
  private async correctionsOf(
    sql: Sql,
    id: string,
    before_id?: string
  ): Promise<LedgerEntry[]> {
    const rows = before_id
      ? await sql.execute(
          `select c.* from "financial_entry" c, "financial_entry" r
           where c."corrects_entry_id" = ? and c."deleted_at" is null
             and r."id" = ? and c."id" <> r."id" and c."recorded_at" < r."recorded_at"`,
          [id, before_id]
        )
      : await sql.execute(
          `select * from "financial_entry" where "corrects_entry_id" = ? and "deleted_at" is null`,
          [id]
        )
    return rows.map(toEntry)
  }
}

function entryWhere(filter: EntryFilter) {
  const where = [`"store_id" = ?`, `"deleted_at" is null`]
  const params: unknown[] = [requireId(filter?.store_id, "store_id")]
  if (filter.order_id !== undefined) {
    where.push(`"order_id" = ?`)
    params.push(requireId(filter.order_id, "order_id"))
  }
  if (filter.supplier_order_id !== undefined) {
    where.push(`"supplier_order_id" = ?`)
    params.push(requireId(filter.supplier_order_id, "supplier_order_id"))
  }
  if (filter.kind !== undefined) {
    if (!(ENTRY_KINDS as readonly string[]).includes(filter.kind))
      throw new FinanceError("invalid_request", 400, "kind is invalid")
    where.push(`"kind" = ?`)
    params.push(filter.kind)
  }
  if (filter.status !== undefined) {
    if (!(ENTRY_STATUSES as readonly string[]).includes(filter.status))
      throw new FinanceError("invalid_request", 400, "status is invalid")
    where.push(`"status" = ?`)
    params.push(filter.status)
  }
  if (filter.from !== undefined) {
    where.push(`"occurred_at" >= ?`)
    params.push(toDate(filter.from, "from"))
  }
  if (filter.to !== undefined) {
    where.push(`"occurred_at" < ?`)
    params.push(toDate(filter.to, "to"))
  }
  return { where: where.join(" and "), params }
}

export default FinanceLedgerModuleService
