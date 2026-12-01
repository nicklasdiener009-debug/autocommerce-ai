import type {
  Checkpoint,
  ReliabilityEventType,
  RunKind,
  RunStatus,
  SupplierId,
  SyncDomain,
  SyncRunReport,
} from "../contract"

/**
 * Persistence of runs, checkpoints, events and quality scores (module
 * `supplier_sync`). The orchestrator depends on this interface only, so its
 * rules are unit-tested with an in-memory store and integration-tested with
 * the real module (`serviceStore`).
 */

export type StoredRun = SyncRunReport & {
  effective_kind: Exclude<RunKind, "recovery">
  recovers_run_id?: string | null
  /**
   * Results without an input observation, by code (absent_from_snapshot,
   * cost_missing): counted apart from `counts`, never as fetched records.
   */
  derived_results?: Record<string, number>
}

export type SyncEvent = {
  supplier_id: SupplierId
  run_id: string
  domain: SyncDomain
  type: ReliabilityEventType
  code?: string | null
  occurred_at: string
}

export type QualityScoreRow = {
  link_id: string
  supplier_id: SupplierId
  product_id: string | null
  score: number | null
  rules_version: string
  components: unknown
  computed_at: string
}

export type RunFilter = {
  supplier_id?: SupplierId
  domain?: SyncDomain
  status?: RunStatus[]
  /** Runs started at or after this time. */
  since?: Date
  exclude_kinds?: RunKind[]
}

export interface SyncStore {
  createRun(run: Omit<StoredRun, "id">): Promise<StoredRun>
  updateRun(id: string, patch: Partial<StoredRun>): Promise<void>
  getRun(id: string): Promise<StoredRun | null>
  /** Newest first. */
  listRuns(filter: RunFilter, take: number): Promise<StoredRun[]>
  getCheckpoint(
    supplierId: SupplierId,
    domain: SyncDomain
  ): Promise<Checkpoint | null>
  saveCheckpoint(
    supplierId: SupplierId,
    domain: SyncDomain,
    checkpoint: Checkpoint
  ): Promise<void>
  addEvents(events: SyncEvent[]): Promise<void>
  listEvents(supplierId: SupplierId, since: Date): Promise<SyncEvent[]>
  upsertQualityScores(rows: QualityScoreRow[]): Promise<void>
  listQualityScores(filter: {
    supplier_id?: SupplierId
    link_ids?: string[]
    max_score?: number
    take: number
    skip?: number
  }): Promise<QualityScoreRow[]>
}

const iso = (d: unknown): string | undefined =>
  d == null ? undefined : new Date(d as string).toISOString()

/** Module row → report (dates as ISO strings, nulls dropped). */
export function rowToRun(r: any): StoredRun {
  return {
    id: r.id,
    supplier_id: r.supplier_id,
    domain: r.domain,
    kind: r.kind,
    effective_kind: r.effective_kind,
    trigger: r.trigger,
    status: r.status,
    started_at: iso(r.started_at)!,
    finished_at: iso(r.finished_at),
    attempt: r.attempt ?? 1,
    recovers_run_id: r.recovers_run_id ?? null,
    checkpoint_in: r.checkpoint_in ?? undefined,
    checkpoint_out: r.checkpoint_out ?? undefined,
    counts: r.counts,
    error_summary: r.error_summary ?? {},
    source_meta: r.source_meta ?? {},
    catalogue_import_run_id: r.catalogue_import_run_id ?? undefined,
    quarantine: r.quarantine ?? [],
    derived_results: r.derived_results ?? {},
  }
}

function runToRow(run: Partial<StoredRun>): Record<string, unknown> {
  const row: Record<string, unknown> = { ...run }
  for (const k of ["started_at", "finished_at"] as const) {
    if (typeof run[k] === "string") row[k] = new Date(run[k] as string)
  }
  for (const k of ["checkpoint_in", "checkpoint_out"] as const) {
    if (k in run && run[k] === undefined) row[k] = null
  }
  return row
}

/** `SyncStore` over the `supplier_sync` module service. */
export function serviceStore(svc: any): SyncStore {
  return {
    async createRun(run) {
      const created = await svc.createSupplierSyncRuns(runToRow(run))
      return rowToRun(created)
    },
    async updateRun(id, patch) {
      const { id: _drop, ...rest } = patch as StoredRun
      await svc.updateSupplierSyncRuns({ id, ...runToRow(rest) })
    },
    async getRun(id) {
      const [row] = await svc.listSupplierSyncRuns({ id }, { take: 1 })
      return row ? rowToRun(row) : null
    },
    async listRuns(f, take) {
      const filters: Record<string, unknown> = {}
      if (f.supplier_id) filters.supplier_id = f.supplier_id
      if (f.domain) filters.domain = f.domain
      if (f.status) filters.status = f.status
      if (f.since) filters.started_at = { $gte: f.since }
      if (f.exclude_kinds?.length) filters.kind = { $nin: f.exclude_kinds }
      const rows = await svc.listSupplierSyncRuns(filters, {
        take,
        order: { started_at: "DESC" },
      })
      return rows.map(rowToRun)
    },
    async getCheckpoint(supplier_id, domain) {
      const [row] = await svc.listSupplierSyncCheckpoints(
        { supplier_id, domain },
        { take: 1 }
      )
      if (!row) return null
      const cp: Checkpoint = { run_id: row.run_id }
      if (row.cursor != null) cp.cursor = row.cursor
      if (row.since != null) cp.since = row.since
      if (row.sequence != null) cp.sequence = row.sequence
      return cp
    },
    async saveCheckpoint(supplier_id, domain, cp) {
      const data = {
        cursor: cp.cursor ?? null,
        since: cp.since ?? null,
        sequence: cp.sequence ?? null,
        run_id: cp.run_id,
      }
      const [row] = await svc.listSupplierSyncCheckpoints(
        { supplier_id, domain },
        { take: 1 }
      )
      if (row) await svc.updateSupplierSyncCheckpoints({ id: row.id, ...data })
      else
        await svc.createSupplierSyncCheckpoints({
          supplier_id,
          domain,
          ...data,
        })
    },
    async addEvents(events) {
      if (!events.length) return
      await svc.createSupplierSyncEvents(
        events.map((e) => ({
          ...e,
          code: e.code ?? null,
          occurred_at: new Date(e.occurred_at),
        }))
      )
    },
    async listEvents(supplier_id, since) {
      const rows = await svc.listSupplierSyncEvents(
        { supplier_id, occurred_at: { $gte: since } },
        { take: null, order: { occurred_at: "DESC" } }
      )
      return rows.map((r: any) => ({
        supplier_id: r.supplier_id,
        run_id: r.run_id,
        domain: r.domain,
        type: r.type,
        code: r.code,
        occurred_at: iso(r.occurred_at)!,
      }))
    },
    async upsertQualityScores(rows) {
      if (!rows.length) return
      const existing = await svc.listProductQualityScores(
        { link_id: rows.map((r) => r.link_id) },
        { take: null, select: ["id", "link_id"] }
      )
      const byLink = new Map<string, string>(
        existing.map((e: any) => [e.link_id, e.id])
      )
      const toRow = (r: QualityScoreRow) => ({
        ...r,
        computed_at: new Date(r.computed_at),
      })
      const create = rows.filter((r) => !byLink.has(r.link_id)).map(toRow)
      const update = rows
        .filter((r) => byLink.has(r.link_id))
        .map((r) => ({ id: byLink.get(r.link_id), ...toRow(r) }))
      if (create.length) await svc.createProductQualityScores(create)
      if (update.length) await svc.updateProductQualityScores(update)
    },
    async listQualityScores(f) {
      const filters: Record<string, unknown> = {}
      if (f.supplier_id) filters.supplier_id = f.supplier_id
      if (f.link_ids) filters.link_id = f.link_ids
      if (f.max_score !== undefined) filters.score = { $lte: f.max_score }
      const rows = await svc.listProductQualityScores(filters, {
        take: f.take,
        skip: f.skip ?? 0,
        order: { score: "ASC" },
      })
      return rows.map((r: any) => ({
        link_id: r.link_id,
        supplier_id: r.supplier_id,
        product_id: r.product_id ?? null,
        score: r.score ?? null,
        rules_version: r.rules_version,
        components: r.components,
        computed_at: iso(r.computed_at)!,
      }))
    },
  }
}
