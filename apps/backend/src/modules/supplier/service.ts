import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import type {
  SupplierConfig,
  SupplierHealth,
  SupplierStatus,
  SyncDomain,
} from "../../lib/supplier/contract"
import Supplier from "./models/supplier"
import {
  applySyncAttempt,
  checkTransition,
  fromRow,
  prepareCreate,
  prepareUpdate,
  secretStatus,
  SupplierRegistryError,
  toRow,
  type StatusActor,
} from "./registry"
import { statusSchema } from "./schema"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

const TABLE = "supplier"
const JSON_COLUMNS = new Set([
  "feed",
  "auth",
  "markets",
  "currencies",
  "categories",
  "capabilities",
  "mapping",
  "rate_limit",
  "schedule",
  "return_info",
  "last_attempted_sync_at",
  "last_successful_sync_at",
])

/**
 * Supplier registry (supplier-pipeline.md section 3). Every write is validated
 * by the strict schemas in ./schema; read-modify-write changes take a row lock
 * so concurrent writers (operator edits, orchestrator sync attempts for other
 * domains) never lose each other's changes. The generated CRUD methods are
 * named `*SupplierRecords` so the contract's method names stay free.
 */
class SupplierModuleService extends MedusaService({
  SupplierRecord: Supplier,
}) {
  async createSupplier(input: unknown): Promise<SupplierConfig> {
    const config = prepareCreate(input)
    const [existing] = await this.listSupplierRecords(
      { id: config.id },
      { withDeleted: true }
    )
    if (existing) {
      throw new SupplierRegistryError(
        "already_exists",
        `supplier ${config.id} already exists`
      )
    }
    try {
      await this.createSupplierRecords(toRow(config) as any)
    } catch (e) {
      const code = (e as { code?: string })?.code
      if (
        code === "23505" ||
        /already exists|duplicate key|unique/i.test(
          String((e as Error)?.message)
        )
      ) {
        throw new SupplierRegistryError(
          "already_exists",
          `supplier ${config.id} already exists`
        )
      }
      throw e
    }
    return this.getSupplier(config.id)
  }

  async getSupplier(id: string): Promise<SupplierConfig> {
    const [row] = await this.listSupplierRecords({ id })
    if (!row)
      throw new SupplierRegistryError(
        "not_found",
        `supplier ${String(id).slice(0, 40)} not found`
      )
    return fromRow(row as unknown as Record<string, unknown>)
  }

  async listSuppliers(
    filter: { status?: SupplierStatus | SupplierStatus[] } = {}
  ): Promise<SupplierConfig[]> {
    const where: Record<string, unknown> = {}
    if (filter.status !== undefined) {
      const list = Array.isArray(filter.status)
        ? filter.status
        : [filter.status]
      for (const s of list) {
        if (!statusSchema.safeParse(s).success) {
          throw new SupplierRegistryError("invalid", "unknown status filter")
        }
      }
      where.status = list
    }
    const rows = await this.listSupplierRecords(where, { order: { id: "ASC" } })
    return rows.map((r) => fromRow(r as unknown as Record<string, unknown>))
  }

  @InjectManager()
  async updateSupplier(
    id: string,
    patch: unknown,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    return this.updateSupplier_(id, patch, sharedContext)
  }

  @InjectManager()
  async setStatus(
    id: string,
    status: unknown,
    actor: StatusActor = "operator",
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    return this.setStatus_(id, status, actor, sharedContext)
  }

  /** Written by the orchestrator (owner E) only; codes and times, never data. */
  @InjectManager()
  async recordSyncAttempt(
    supplierId: string,
    domain: SyncDomain,
    attempt: {
      attempted_at: string
      succeeded: boolean
      health: SupplierHealth
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    return this.recordSyncAttempt_(supplierId, domain, attempt, sharedContext)
  }

  /** Which `*_ref` names are set; never values (section 3). */
  async secretStatus(
    config: Pick<SupplierConfig, "auth">
  ): Promise<Record<string, boolean>> {
    return secretStatus(config)
  }

  @InjectTransactionManager()
  protected async updateSupplier_(
    id: string,
    patch: unknown,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const existing = await this.lockRow(sql, id)
    const next = prepareUpdate(existing, patch)
    const row = toRow(next)
    delete row.id
    delete row.status
    delete row.health
    delete row.last_attempted_sync_at
    delete row.last_successful_sync_at
    await this.writeColumns(sql, id, row)
    return next
  }

  @InjectTransactionManager()
  protected async setStatus_(
    id: string,
    status: unknown,
    actor: StatusActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const existing = await this.lockRow(sql, id)
    const target = checkTransition(existing.status, status, actor)
    if (target !== existing.status) {
      await this.writeColumns(sql, id, { status: target })
    }
    return { ...existing, status: target }
  }

  @InjectTransactionManager()
  protected async recordSyncAttempt_(
    supplierId: string,
    domain: SyncDomain,
    attempt: unknown,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierConfig> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const existing = await this.lockRow(sql, supplierId)
    const change = applySyncAttempt(existing, domain, attempt)
    await this.writeColumns(sql, supplierId, change)
    return { ...existing, ...change }
  }

  /** Reads and row-locks one supplier inside the caller's transaction. */
  private async lockRow(sql: Sql, id: string): Promise<SupplierConfig> {
    const rows = await sql.execute(
      `select * from "${TABLE}" where "id" = ? and "deleted_at" is null for update`,
      [id]
    )
    if (!rows?.[0]) {
      throw new SupplierRegistryError(
        "not_found",
        `supplier ${String(id).slice(0, 40)} not found`
      )
    }
    return fromRow(rows[0])
  }

  private async writeColumns(
    sql: Sql,
    id: string,
    values: Record<string, unknown>
  ) {
    const cols = Object.keys(values)
    const sets = cols.map((c) =>
      JSON_COLUMNS.has(c) ? `"${c}" = ?::jsonb` : `"${c}" = ?`
    )
    const params = cols.map((c) =>
      JSON_COLUMNS.has(c) ? JSON.stringify(values[c]) : (values[c] ?? null)
    )
    await sql.execute(
      `update "${TABLE}" set ${sets.join(", ")}, "updated_at" = now() where "id" = ? and "deleted_at" is null`,
      [...params, id]
    )
  }
}

export default SupplierModuleService
