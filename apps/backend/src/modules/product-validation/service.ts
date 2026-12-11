import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type {
  AttestationDecision,
  AttestationKind,
  CheckResult,
  CostInputKind,
  Market,
  ValidationStatus,
} from "../../lib/validation/types"
import { ProductValidationError } from "./errors"
import ValidationAttestation from "./models/validation-attestation"
import ValidationCostInput from "./models/validation-cost-input"
import ValidationResult from "./models/validation-result"
import ValidationRun from "./models/validation-run"
import {
  FINISH_STATUSES,
  bad,
  checkAttestation,
  checkCostInput,
  checkFinishInput,
  checkRuleVersion,
  effectiveStatus,
  optionalId,
  requireCode,
  requireId,
  requireOneOf,
  requireText,
  type CostInputRequest,
  type FinishInput,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type ValidationRunRow = {
  id: string
  link_id: string
  product_id: string
  store_id: string | null
  rule_version: string
  /** As stored; never `expired`. */
  status: Exclude<ValidationStatus, "expired">
  /** What readers use: `expired` when `expired_at` is set. */
  effective_status: ValidationStatus
  started_at: Date
  finished_at: Date | null
  input_hash: string | null
  dependencies: Record<string, unknown> | null
  expired_at: Date | null
  expired_reason: string | null
}

export type ValidationResultRow = CheckResult & {
  id: string
  run_id: string
}

export type AttestationRow = {
  id: string
  link_id: string
  kind: AttestationKind
  decision: AttestationDecision
  reason_code: string
  catalogue_hash: string
  decided_by: string
  decided_at: Date
}

export type CostInputRow = {
  id: string
  link_id: string | null
  market: Market
  kind: CostInputKind
  value: string
  entered_by: string
  entered_at: Date
}

export type StartRunInput = {
  link_id: string
  product_id: string
  store_id?: string | null
  rule_version: string
}

export type RunFilter = {
  link_id?: string
  product_id?: string
  store_id?: string
  status?: ValidationStatus
}

const forbiddenWrite = () =>
  new ProductValidationError(
    "write_forbidden",
    403,
    "validation rows are written only through the product validation service"
  )
const notFound = () =>
  new ProductValidationError("run_not_found", 404, "validation run not found")

const toRun = (r: Record<string, any>): ValidationRunRow => {
  const expired_at = r.expired_at ? new Date(r.expired_at) : null
  return {
    id: r.id,
    link_id: r.link_id,
    product_id: r.product_id,
    store_id: r.store_id ?? null,
    rule_version: r.rule_version,
    status: r.status,
    effective_status: effectiveStatus({ status: r.status, expired_at }),
    started_at: new Date(r.started_at),
    finished_at: r.finished_at ? new Date(r.finished_at) : null,
    input_hash: r.input_hash ?? null,
    dependencies:
      typeof r.dependencies === "string"
        ? JSON.parse(r.dependencies)
        : (r.dependencies ?? null),
    expired_at,
    expired_reason: r.expired_reason ?? null,
  }
}
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const toResult = (r: Record<string, any>): ValidationResultRow => ({
  id: r.id,
  run_id: r.run_id,
  check_id: r.check_id,
  stage: Number(r.stage) as ValidationResultRow["stage"],
  mandatory: r.mandatory,
  status: r.status,
  evidence: r.evidence,
  details: json(r.details),
  message: r.message,
})
const toAttestation = (r: Record<string, any>): AttestationRow => ({
  id: r.id,
  link_id: r.link_id,
  kind: r.kind,
  decision: r.decision,
  reason_code: r.reason_code,
  catalogue_hash: r.catalogue_hash,
  decided_by: r.decided_by,
  decided_at: new Date(r.decided_at),
})
const toCost = (r: Record<string, any>): CostInputRow => ({
  id: r.id,
  link_id: r.link_id ?? null,
  market: r.market,
  kind: r.kind,
  value: r.value,
  entered_by: r.entered_by,
  entered_at: new Date(r.entered_at),
})

/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw forbiddenWrite()
}

/**
 * Product validation storage (product-lifecycle.md section 7.1). The rules
 * live in src/lib/validation; this module only stores runs, results,
 * attestations and cost inputs. It does not check who is calling.
 *
 * - A run is written `pending` by `startRun`, finished once with its results
 *   in one transaction by `finishRun`, and expired at most once by
 *   `expireRun`. Nothing else changes it.
 * - Results, attestations and cost inputs are append-only; the latest row per
 *   key counts (attestations: per kind and catalogue hash). Timestamps of one
 *   key rise strictly (an advisory lock plus max(now, last + 1 ms)), and ties
 *   still resolve by `id`, so "newest" is always deterministic.
 * - The generated CRUD writers are disabled (they throw `write_forbidden`);
 *   reads stay available.
 */
class ProductValidationModuleService extends MedusaService({
  ValidationRun,
  ValidationResult,
  ValidationAttestation,
  ValidationCostInput,
}) {
  // ----- generated writers disabled ------------------------------------------
  createValidationRuns = refuse
  updateValidationRuns = refuse
  deleteValidationRuns = refuse
  softDeleteValidationRuns = refuse
  restoreValidationRuns = refuse
  createValidationResults = refuse
  updateValidationResults = refuse
  deleteValidationResults = refuse
  softDeleteValidationResults = refuse
  restoreValidationResults = refuse
  createValidationAttestations = refuse
  updateValidationAttestations = refuse
  deleteValidationAttestations = refuse
  softDeleteValidationAttestations = refuse
  restoreValidationAttestations = refuse
  createValidationCostInputs = refuse
  updateValidationCostInputs = refuse
  deleteValidationCostInputs = refuse
  softDeleteValidationCostInputs = refuse
  restoreValidationCostInputs = refuse

  // ----- runs ----------------------------------------------------------------

  /**
   * Writes a `pending` run. One run per link at a time is the caller's lock.
   *
   * Lock order, everywhere: 1. the per-link advisory lock, 2. the run row.
   * `startRun` and `finishRun` both take the link lock first, so they cannot
   * deadlock. `started_at` rises strictly per link under that lock, so "a
   * later run" is never ambiguous.
   */
  @InjectManager()
  async startRun(
    input: StartRunInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow> {
    return this.startRun_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async startRun_(
    input: StartRunInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow> {
    const link_id = requireId(input?.link_id, "link_id")
    const product_id = requireId(input.product_id, "product_id")
    const store_id = optionalId(input.store_id, "store_id")
    const rule_version = requireText(input.rule_version, "rule_version")
    const sql = sharedContext.transactionManager as unknown as Sql
    await lockLink(sql, link_id)
    const rows = await sql.execute(
      `insert into "validation_run" ("id", "link_id", "product_id", "store_id", "rule_version", "status", "started_at")
       values (?, ?, ?, ?, ?, 'pending', greatest(clock_timestamp(), coalesce((select max("started_at") from "validation_run" where "link_id" = ?), '-infinity'::timestamptz) + interval '1 millisecond'))
       returning *`,
      [
        generateEntityId(undefined, "vrun"),
        link_id,
        product_id,
        store_id,
        rule_version,
        link_id,
      ]
    )
    return toRun(rows[0])
  }

  /**
   * Writes the results and the finished run in ONE transaction. Refuses an
   * unknown run (404), a run that is already finished (409), status `pending`
   * or `expired`, an unknown check, duplicate check IDs and a passing status
   * that the results or dependencies cannot support (400).
   */
  @InjectManager()
  async finishRun(
    run_id: string,
    input: FinishInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow> {
    return this.finishRun_(run_id, input, sharedContext)
  }

  @InjectTransactionManager()
  protected async finishRun_(
    run_id: string,
    input: FinishInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow> {
    requireId(run_id, "run_id")
    const checked = checkFinishInput(input)
    const sql = sharedContext.transactionManager as unknown as Sql
    // Lock order: link lock, then the run row (see startRun).
    const link = await sql.execute(
      `select "link_id" from "validation_run" where "id" = ? and "deleted_at" is null`,
      [run_id]
    )
    if (!link[0]) throw notFound()
    await lockLink(sql, link[0].link_id)
    const found = await sql.execute(
      `select * from "validation_run" where "id" = ? and "deleted_at" is null for update`,
      [run_id]
    )
    if (!found[0]) throw notFound()
    if (found[0].finished_at || found[0].status !== "pending")
      throw new ProductValidationError(
        "run_already_finished",
        409,
        "validation run is already finished"
      )
    // An older run must never become the latest finished one of its link
    // and store (section 7.2), whatever the status of the later run.
    const later = await sql.execute(
      `select 1 from "validation_run"
       where "link_id" = ? and "store_id" is not distinct from ? and "deleted_at" is null
         and ("started_at", "id") > (select "started_at", "id" from "validation_run" where "id" = ?)
       limit 1`,
      [found[0].link_id, found[0].store_id ?? null, run_id]
    )
    if (later[0])
      throw new ProductValidationError(
        "run_superseded",
        409,
        "a later run of this link has started"
      )
    checkRuleVersion(
      checked.status,
      checked.dependencies,
      found[0].rule_version
    )
    for (const r of checked.results) {
      await sql.execute(
        `insert into "validation_result" ("id", "run_id", "check_id", "stage", "mandatory", "status", "evidence", "details", "message")
         values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)`,
        [
          generateEntityId(undefined, "vres"),
          run_id,
          r.check_id,
          r.stage,
          r.mandatory,
          r.status,
          r.evidence,
          JSON.stringify(r.details),
          r.message,
        ]
      )
    }
    const rows = await sql.execute(
      `update "validation_run" set "status" = ?, "finished_at" = greatest(clock_timestamp(), coalesce((select max("finished_at") from "validation_run" where "link_id" = ?), '-infinity'::timestamptz) + interval '1 millisecond'), "input_hash" = ?, "dependencies" = ?::jsonb, "updated_at" = now()
       where "id" = ? returning *`,
      [
        checked.status,
        found[0].link_id,
        checked.input_hash,
        JSON.stringify(checked.dependencies),
        run_id,
      ]
    )
    return toRun(rows[0])
  }

  /**
   * Sets `expired_at` and `expired_reason` once. Returns true when this call
   * changed the run, false when it was already expired. Refuses an unknown
   * run (404) and an unfinished one (409). One conditional update, so
   * concurrent calls change the run exactly once.
   */
  @InjectManager()
  async expireRun(
    run_id: string,
    reason: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    requireId(run_id, "run_id")
    const expired_reason = requireText(reason, "reason")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "validation_run" set "expired_at" = now(), "expired_reason" = ?, "updated_at" = now()
       where "id" = ? and "deleted_at" is null and "finished_at" is not null and "expired_at" is null returning "id"`,
      [expired_reason, run_id]
    )
    if (rows[0]) return true
    const existing = await sql.execute(
      `select "finished_at" from "validation_run" where "id" = ? and "deleted_at" is null`,
      [run_id]
    )
    if (!existing[0]) throw notFound()
    if (!existing[0].finished_at)
      throw new ProductValidationError(
        "run_not_finished",
        409,
        "validation run is not finished"
      )
    return false
  }

  /**
   * The newest finished run (expired or not) of the link for one store, or
   * null (section 7.2). `store_id` null reads the runs without a store
   * (PROMPT-006), which are eligible for no store.
   */
  @InjectManager()
  async latestFinishedRun(
    link_id: string,
    store_id: string | null = null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow | null> {
    requireId(link_id, "link_id")
    const store = optionalId(store_id, "store_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "validation_run" where "link_id" = ? and "store_id" is not distinct from ? and "finished_at" is not null and "deleted_at" is null
       order by "finished_at" desc, "id" desc limit 1`,
      [link_id, store]
    )
    return rows[0] ? toRun(rows[0]) : null
  }

  /**
   * The newest finished run of the link per store, the runs without a store
   * included (as `store_id` null), ordered by store ID with null last.
   */
  @InjectManager()
  async latestFinishedRunsByStore(
    link_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow[]> {
    requireId(link_id, "link_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("store_id") * from "validation_run"
       where "link_id" = ? and "finished_at" is not null and "deleted_at" is null
       order by "store_id" asc nulls last, "finished_at" desc, "id" desc`,
      [link_id]
    )
    return rows.map(toRun)
  }

  /** A run with its results (stage, then check ID); 404 for an unknown ID. */
  @InjectManager()
  async getRun(
    run_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ValidationRunRow & { results: ValidationResultRow[] }> {
    requireId(run_id, "run_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "validation_run" where "id" = ? and "deleted_at" is null`,
      [run_id]
    )
    if (!rows[0]) throw notFound()
    const results = await sql.execute(
      `select * from "validation_result" where "run_id" = ? and "deleted_at" is null order by "stage" asc, "check_id" asc`,
      [run_id]
    )
    return { ...toRun(rows[0]), results: results.map(toResult) }
  }

  /** Runs, newest started first. `status: "expired"` matches `expired_at`. */
  @InjectManager()
  async listRuns(
    filter: RunFilter = {},
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ runs: ValidationRunRow[]; count: number }> {
    const where: string[] = [`"deleted_at" is null`]
    const params: unknown[] = []
    if (filter.link_id !== undefined) {
      where.push(`"link_id" = ?`)
      params.push(requireId(filter.link_id, "link_id"))
    }
    if (filter.product_id !== undefined) {
      where.push(`"product_id" = ?`)
      params.push(requireId(filter.product_id, "product_id"))
    }
    if (filter.store_id !== undefined) {
      where.push(`"store_id" = ?`)
      params.push(requireId(filter.store_id, "store_id"))
    }
    if (filter.status !== undefined) {
      if (filter.status === "expired") where.push(`"expired_at" is not null`)
      else {
        requireOneOf(
          filter.status,
          ["pending", ...FINISH_STATUSES] as const,
          "status"
        )
        where.push(`"expired_at" is null and "status" = ?`)
        params.push(filter.status)
      }
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "validation_run" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "validation_run" where ${cond} order by "started_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { runs: rows.map(toRun), count: Number(count) }
  }

  // ----- attestations ----------------------------------------------------------

  /**
   * Appends an attestation. This module does not check who is calling: the
   * admin route that wraps it must require `auth_context.actor_type` "user"
   * (API keys get 403) and pass that user's ID as `decided_by`.
   */
  @InjectManager()
  async addAttestation(
    input: {
      link_id: string
      kind: AttestationKind
      decision: AttestationDecision
      reason_code: string
      catalogue_hash: string
      decided_by: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AttestationRow> {
    return this.addAttestation_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async addAttestation_(
    input: Parameters<ProductValidationModuleService["addAttestation"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AttestationRow> {
    const v = checkAttestation(input)
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `validation_attestation:${v.link_id}:${v.kind}`,
    ])
    const last = await sql.execute(
      `select max("decided_at") as "at" from "validation_attestation" where "link_id" = ? and "kind" = ?`,
      [v.link_id, v.kind]
    )
    const decided_at = nextTime(last[0]?.at)
    const rows = await sql.execute(
      `insert into "validation_attestation" ("id", "link_id", "kind", "decision", "reason_code", "catalogue_hash", "decided_by", "decided_at")
       values (?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "vatt"),
        v.link_id,
        v.kind,
        v.decision,
        v.reason_code,
        v.catalogue_hash,
        v.decided_by,
        decided_at,
      ]
    )
    return toAttestation(rows[0])
  }

  /**
   * The newest attestation per kind and catalogue hash for a link, so a
   * decision on other content never hides the one on the current content.
   */
  @InjectManager()
  async latestAttestations(
    link_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AttestationRow[]> {
    requireId(link_id, "link_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("kind", "catalogue_hash") * from "validation_attestation"
       where "link_id" = ? and "deleted_at" is null
       order by "kind", "catalogue_hash", "decided_at" desc, "id" desc`,
      [link_id]
    )
    return rows.map(toAttestation)
  }

  // ----- cost inputs -------------------------------------------------------------

  /**
   * Appends a cost input. Shipping needs a `link_id`; payment fees must not
   * have one. The value is a non-negative integer string of at most 12 digits
   * (`payment_fee_bp` at most 10000). Like attestations, the caller's
   * identity is the route's concern.
   */
  @InjectManager()
  async addCostInput(
    input: CostInputRequest,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostInputRow> {
    return this.addCostInput_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async addCostInput_(
    input: CostInputRequest,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostInputRow> {
    const v = checkCostInput(input)
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `validation_cost_input:${v.link_id ?? ""}:${v.market}:${v.kind}`,
    ])
    const last = await sql.execute(
      `select max("entered_at") as "at" from "validation_cost_input"
       where "link_id" is not distinct from ? and "market" = ? and "kind" = ?`,
      [v.link_id, v.market, v.kind]
    )
    const entered_at = nextTime(last[0]?.at)
    const rows = await sql.execute(
      `insert into "validation_cost_input" ("id", "link_id", "market", "kind", "value", "entered_by", "entered_at")
       values (?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "vcost"),
        v.link_id,
        v.market,
        v.kind,
        v.value,
        v.entered_by,
        entered_at,
      ]
    )
    return toCost(rows[0])
  }

  /**
   * The newest cost input per market and kind: shipping rows of this link,
   * and payment fee rows (`link_id` null) that apply to every link.
   */
  @InjectManager()
  async latestCostInputs(
    link_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostInputRow[]> {
    requireId(link_id, "link_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("market", "kind") * from "validation_cost_input"
       where "deleted_at" is null
         and (("kind" = 'shipping_cost_minor' and "link_id" = ?)
           or ("kind" <> 'shipping_cost_minor' and "link_id" is null))
       order by "market", "kind", "entered_at" desc, "id" desc`,
      [link_id]
    )
    return rows.map(toCost)
  }
}

/** Serialises writes of one link; always the first lock taken. */
async function lockLink(sql: Sql, link_id: string) {
  await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
    `validation_run:${link_id}`,
  ])
}

/** Strictly after the previous row of the same key, never in the past. */
function nextTime(previous: unknown): Date {
  const now = Date.now()
  return new Date(
    previous ? Math.max(now, new Date(previous as string).getTime() + 1) : now
  )
}

export default ProductValidationModuleService
