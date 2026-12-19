import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import { PricingError, notFound } from "./errors"
import CompetitorObservation from "./models/competitor-observation"
import PricingCostProfile from "./models/cost-profile"
import PriceExperiment from "./models/price-experiment"
import PriceHistory from "./models/price-history"
import PriceProposal from "./models/price-proposal"
import PricingAlertAck from "./models/alert-ack"
import PricingAlert from "./models/pricing-alert"
import {
  HOLD_ALERT_KINDS,
  type ExperimentDesign,
  type RefundRateStats,
  type ShippingStats,
  ID,
  PROPOSAL_STATUSES,
  type AlertKind,
  type AlertSeverity,
  type CompetitorRow,
  type EvidenceInput,
  type Preview,
  type ProfileComponent,
  type ProfileComponentKey,
  type ProposalInputs,
  type ProposalSource,
  type ProposalStatus,
  type Verification,
} from "./rules"
import type { PricingRuleSet } from "../../lib/pricing/rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type Proposal = {
  id: string
  store_id: string
  variant_id: string
  region_id: string | null
  currency: string
  market: string
  current_minor: number
  proposed_minor: number
  source: ProposalSource
  reason_code: string
  status: ProposalStatus
  preview: Preview
  inputs: ProposalInputs
  cost_observed_at: Date
  rollback_of_history_id: string | null
  idempotency_key: string
  created_by: string
  created_at: Date
  decided_by: string | null
  decided_at: Date | null
  policy_version: string | null
  approval_id: string | null
  conflict_minor: number | null
  apply_attempt: number
  claimed_by: string | null
}

export type NewProposal = Omit<
  Proposal,
  | "id"
  | "status"
  | "created_at"
  | "decided_by"
  | "decided_at"
  | "policy_version"
  | "approval_id"
  | "conflict_minor"
  | "apply_attempt"
  | "claimed_by"
>

export type HistoryEntry = {
  id: string
  store_id: string
  variant_id: string
  region_id: string | null
  currency: string
  old_minor: number
  new_minor: number
  proposal_id: string
  prev_history_id: string | null
  applied_by: string
  applied_at: Date
  policy_version: string
  approval_id: string | null
  verification: Verification
  verified_minor: number | null
}

export type Alert = {
  id: string
  store_id: string
  variant_id: string
  region_id: string | null
  kind: AlertKind
  severity: AlertSeverity
  status: "open" | "resolved"
  dedupe_key: string
  details: Record<string, unknown>
  exception_id: string | null
  first_seen_at: Date
  last_seen_at: Date
  resolved_at: Date | null
  /** Who acknowledged the alert and when (null until someone does). */
  acknowledged_by: string | null
  acknowledged_at: Date | null
}

export type AlertAck = {
  id: string
  store_id: string
  alert_id: string
  acknowledged_by: string
  acknowledged_at: Date
}

export type CostProfile = {
  id: string
  store_id: string
  market: string
  currency: string
  rule_set: PricingRuleSet
  components: Partial<Record<ProfileComponentKey, ProfileComponent>>
  fee_schedule: EvidenceInput["fee_schedule"]
  entered_by: string
  entered_at: Date
}

const toProfile = (r: Record<string, any>): CostProfile => ({
  id: r.id,
  store_id: r.store_id,
  market: r.market,
  currency: r.currency,
  rule_set: r.rule_set,
  components: r.components,
  fee_schedule: r.fee_schedule ?? null,
  entered_by: r.entered_by,
  entered_at: new Date(r.entered_at),
})

export type Observation = {
  id: string
  store_id: string
  variant_id: string
  source_id: string
  source_ref: string
  kind: "live" | "simulation"
  price_minor: number
  currency: string
  observed_at: Date
  recorded_at: Date
}

export type Experiment = {
  id: string
  store_id: string
  variant_id: string
  name: string
  metric: string
  arms: { label: string; price_minor: number }[]
  design: ExperimentDesign | Record<string, never>
  status: "design" | "cancelled"
  created_by: string
  created_at: Date
  cancelled_by: string | null
}

/** Newest proposal of a price key (the alerts job's cost snapshot). */
export type AlertSnapshot = {
  store_id: string
  variant_id: string
  region_id: string | null
  proposal_id: string
  inputs: ProposalInputs
  cost_observed_at: Date
}

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const int = (v: unknown) => (v === null || v === undefined ? null : Number(v))
const date = (v: unknown) => (v ? new Date(v as string) : null)

const toProposal = (r: Record<string, any>): Proposal => ({
  id: r.id,
  store_id: r.store_id,
  variant_id: r.variant_id,
  region_id: r.region_id ?? null,
  currency: r.currency,
  market: r.market,
  current_minor: Number(r.current_minor),
  proposed_minor: Number(r.proposed_minor),
  source: r.source,
  reason_code: r.reason_code,
  status: r.status,
  preview: json(r.preview),
  inputs: json(r.inputs),
  cost_observed_at: new Date(r.cost_observed_at),
  rollback_of_history_id: r.rollback_of_history_id ?? null,
  idempotency_key: r.idempotency_key,
  created_by: r.created_by,
  created_at: new Date(r.created_at),
  decided_by: r.decided_by ?? null,
  decided_at: date(r.decided_at),
  policy_version: r.policy_version ?? null,
  approval_id: r.approval_id ?? null,
  conflict_minor: int(r.conflict_minor),
  apply_attempt: Number(r.apply_attempt ?? 1),
  claimed_by: r.claimed_by ?? null,
})

const toHistory = (r: Record<string, any>): HistoryEntry => ({
  id: r.id,
  store_id: r.store_id,
  variant_id: r.variant_id,
  region_id: r.region_id ?? null,
  currency: r.currency,
  old_minor: Number(r.old_minor),
  new_minor: Number(r.new_minor),
  proposal_id: r.proposal_id,
  prev_history_id: r.prev_history_id ?? null,
  applied_by: r.applied_by,
  applied_at: new Date(r.applied_at),
  policy_version: r.policy_version,
  approval_id: r.approval_id ?? null,
  verification: r.verification,
  verified_minor: int(r.verified_minor),
})

const toAlert = (r: Record<string, any>): Alert => ({
  id: r.id,
  store_id: r.store_id,
  variant_id: r.variant_id,
  region_id: r.region_id ?? null,
  kind: r.kind,
  severity: r.severity,
  status: r.status,
  dedupe_key: r.dedupe_key,
  details: json(r.details),
  exception_id: r.exception_id ?? null,
  first_seen_at: new Date(r.first_seen_at),
  last_seen_at: new Date(r.last_seen_at),
  resolved_at: date(r.resolved_at),
  acknowledged_by: r.acknowledged_by ?? null,
  acknowledged_at: date(r.acknowledged_at),
})

const toAck = (r: Record<string, any>): AlertAck => ({
  id: r.id,
  store_id: r.store_id,
  alert_id: r.alert_id,
  acknowledged_by: r.acknowledged_by,
  acknowledged_at: new Date(r.acknowledged_at),
})

const toObservation = (r: Record<string, any>): Observation => ({
  id: r.id,
  store_id: r.store_id,
  variant_id: r.variant_id,
  source_id: r.source_id,
  source_ref: r.source_ref,
  kind: r.kind,
  price_minor: Number(r.price_minor),
  currency: r.currency,
  observed_at: new Date(r.observed_at),
  recorded_at: new Date(r.recorded_at),
})

const toExperiment = (r: Record<string, any>): Experiment => ({
  id: r.id,
  store_id: r.store_id,
  variant_id: r.variant_id,
  name: r.name,
  metric: r.metric,
  arms: json(r.arms),
  design: json(r.design) ?? {},
  status: r.status,
  created_by: r.created_by,
  created_at: new Date(r.created_at),
  cancelled_by: r.cancelled_by ?? null,
})

const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v)
const need = (v: unknown, what: string) => {
  if (!isId(v)) throw notFound(what)
  return v
}
const limitOf = (n: unknown) =>
  Number.isSafeInteger(n) && (n as number) > 0 ? Math.min(n as number, 200) : 50
const offsetOf = (n: unknown) =>
  Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : 0

/** The generated writers this service removes (every write is a method below). */
export const REMOVED_WRITERS = [
  "PriceProposals",
  "PriceHistories",
  "PricingAlerts",
  "PricingAlertAcks",
  "CompetitorObservations",
  "PriceExperiments",
  "PricingCostProfiles",
].flatMap((m) =>
  ["create", "update", "upsert", "delete", "softDelete", "restore"].map(
    (v) => `${v}${m}`
  )
)

/**
 * Pricing storage (commerce-operations.md 7.3, brief AG-012-02). Only this
 * module's tables; Medusa prices are read and written by the workflows in
 * `src/workflows/pricing/` (app container) through the store_launch service.
 *
 * - Every read and write is scoped by `store_id` in SQL: another store's ids
 *   answer 404.
 * - Proposal status changes are conditional updates (`where status = ...`),
 *   so two callers cannot both move one proposal.
 * - `price_history` and `competitor_observation` are insert only (database
 *   triggers); a rollback is a new proposal, never an edit.
 * - The service does not check who calls; routes require admin users.
 */
class PricingModuleService extends MedusaService({
  PriceProposal,
  PriceHistory,
  PricingAlert,
  PricingAlertAck,
  CompetitorObservation,
  PriceExperiment,
  PricingCostProfile,
}) {
  constructor(...args: any[]) {
    super(...args)
    for (const name of REMOVED_WRITERS) {
      Object.defineProperty(this, name, { value: undefined, enumerable: false })
    }
  }

  // ----- proposals -------------------------------------------------------------

  /**
   * Inserts a proposal. Idempotent on `idempotency_key`: a repeat returns the
   * first proposal (`created: false`) when it belongs to the same store and
   * price, else 409 `idempotency_conflict`.
   */
  @InjectManager()
  async createProposal(
    input: NewProposal,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ proposal: Proposal; created: boolean }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "price_proposal" ("id", "store_id", "variant_id", "region_id", "currency", "market", "current_minor", "proposed_minor", "source", "reason_code", "status", "preview", "inputs", "cost_observed_at", "rollback_of_history_id", "idempotency_key", "created_by")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?::jsonb, ?::jsonb, ?, ?, ?, ?)
       on conflict do nothing returning *`,
      [
        generateEntityId(undefined, "pprop"),
        input.store_id,
        input.variant_id,
        input.region_id,
        input.currency,
        input.market,
        input.current_minor,
        input.proposed_minor,
        input.source,
        input.reason_code,
        JSON.stringify(input.preview),
        JSON.stringify(input.inputs),
        input.cost_observed_at,
        input.rollback_of_history_id,
        input.idempotency_key,
        input.created_by,
      ]
    )
    if (rows[0]) return { proposal: toProposal(rows[0]), created: true }
    const [existing] = await sql.execute(
      `select * from "price_proposal" where "idempotency_key" = ? and "deleted_at" is null`,
      [input.idempotency_key]
    )
    if (
      !existing ||
      existing.store_id !== input.store_id ||
      existing.variant_id !== input.variant_id ||
      (existing.region_id ?? null) !== input.region_id
    )
      throw new PricingError(
        "idempotency_conflict",
        409,
        "the idempotency key belongs to another proposal"
      )
    return { proposal: toProposal(existing), created: false }
  }

  @InjectManager()
  async getProposal(
    store_id: string,
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal> {
    need(store_id, "proposal")
    need(id, "proposal")
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "price_proposal" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!row) throw notFound("proposal")
    return toProposal(row)
  }

  @InjectManager()
  async listProposals(
    filter: {
      store_id: string
      variant_id?: string
      status?: ProposalStatus
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal[]> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [need(filter.store_id, "store")]
    if (filter.variant_id !== undefined) {
      where.push(`"variant_id" = ?`)
      params.push(filter.variant_id)
    }
    if (filter.status !== undefined) {
      if (!PROPOSAL_STATUSES.includes(filter.status))
        throw new PricingError("invalid_request", 400, "unknown status")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "price_proposal" where ${where.join(" and ")}
       order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limitOf(filter.limit), offsetOf(filter.offset)]
    )
    return rows.map(toProposal)
  }

  /**
   * After governance allowed attempt `attempt`: `proposed` -> `applying` with
   * the policy version, approval and claiming admin. Only the attempt the
   * caller authorized can claim (`apply_attempt = attempt`); a proposal
   * already `applying` under the same attempt is returned as it is (a
   * concurrent apply of the same attempt), anything else is 409
   * `proposal_not_open`.
   */
  @InjectManager()
  async claimApply(
    store_id: string,
    id: string,
    attempt: number,
    auth: {
      policy_version: string
      approval_id: string | null
      claimed_by: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal> {
    const current = await this.getProposal(store_id, id, sharedContext)
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "price_proposal" set "status" = 'applying', "policy_version" = ?, "approval_id" = ?, "claimed_by" = ?, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" = 'proposed' and "apply_attempt" = ? and "deleted_at" is null returning *`,
      [
        auth.policy_version,
        auth.approval_id,
        auth.claimed_by,
        current.id,
        store_id,
        attempt,
      ]
    )
    if (row) return toProposal(row)
    const now = await this.getProposal(store_id, id, sharedContext)
    if (now.status === "applying" && now.apply_attempt === attempt) return now
    throw new PricingError(
      "proposal_not_open",
      409,
      "the proposal is not open",
      {
        status: now.status,
      }
    )
  }

  /**
   * Takes the next governance attempt of an open proposal (IR-W2-16 F1): the
   * number goes up before `authorize`, so an `allow` stored for an attempt
   * that never claimed (crash, DB error) is never replayed, and two
   * concurrent applies never share a key. 409 when the proposal is not open.
   */
  @InjectManager()
  async beginAttempt(
    store_id: string,
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const current = await this.getProposal(store_id, id, sharedContext)
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "price_proposal" set "apply_attempt" = "apply_attempt" + 1, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" = 'proposed' and "deleted_at" is null returning "apply_attempt"`,
      [current.id, store_id]
    )
    if (row) return Number(row.apply_attempt)
    const now = await this.getProposal(store_id, id, sharedContext)
    throw new PricingError(
      "proposal_not_open",
      409,
      "the proposal is not open",
      {
        status: now.status,
      }
    )
  }

  /**
   * `applying` -> `proposed` after a write that certainly did not happen.
   * The attempt number goes up, so the next apply is a new governance
   * attempt (`price.apply:<id>:<n+1>`) that is evaluated afresh.
   */
  @InjectManager()
  async releaseApply(
    store_id: string,
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal> {
    return this.move(
      sharedContext.manager as unknown as Sql,
      store_id,
      id,
      ["applying"],
      `"status" = 'proposed', "apply_attempt" = "apply_attempt" + 1, "claimed_by" = null, "policy_version" = null, "approval_id" = null`,
      []
    )
  }

  /** `proposed` or `applying` -> `stale`: the store price is no longer the expected one. */
  @InjectManager()
  async markStale(
    store_id: string,
    id: string,
    current_minor: number | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal> {
    return this.move(
      sharedContext.manager as unknown as Sql,
      store_id,
      id,
      ["proposed", "applying"],
      `"status" = 'stale', "conflict_minor" = ?`,
      [current_minor]
    )
  }

  /** `proposed` -> `rejected` by an admin user. */
  @InjectManager()
  async rejectProposal(
    store_id: string,
    id: string,
    actor_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Proposal> {
    return this.move(
      sharedContext.manager as unknown as Sql,
      store_id,
      id,
      ["proposed"],
      `"status" = 'rejected', "decided_by" = ?, "decided_at" = now()`,
      [actor_id]
    )
  }

  private async move(
    sql: Sql,
    store_id: string,
    id: string,
    from: ProposalStatus[],
    set: string,
    params: unknown[]
  ): Promise<Proposal> {
    need(store_id, "proposal")
    need(id, "proposal")
    const [row] = await sql.execute(
      `update "price_proposal" set ${set}, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" in (${from.map(() => "?").join(", ")}) and "deleted_at" is null returning *`,
      [...params, id, store_id, ...from]
    )
    if (row) return toProposal(row)
    const [existing] = await sql.execute(
      `select "status" from "price_proposal" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!existing) throw notFound("proposal")
    throw new PricingError(
      "proposal_not_open",
      409,
      "the proposal is not open",
      {
        status: existing.status,
      }
    )
  }

  // ----- history -----------------------------------------------------------------

  /**
   * One transaction: `applying` -> `applied` and the history entry, chained
   * to the newest entry of the same price. A second apply of the proposal,
   * or a concurrent append on the same price, fails (409) and leaves nothing.
   */
  @InjectManager()
  async recordApplied(
    input: {
      store_id: string
      proposal_id: string
      old_minor: number
      new_minor: number
      verified_minor: number | null
      verification: Verification
      applied_by: string
      applied_at: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ proposal: Proposal; history: HistoryEntry }> {
    return this.recordApplied_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordApplied_(
    input: {
      store_id: string
      proposal_id: string
      old_minor: number
      new_minor: number
      verified_minor: number | null
      verification: Verification
      applied_by: string
      applied_at: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ proposal: Proposal; history: HistoryEntry }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const proposal = await this.move(
      sql,
      input.store_id,
      input.proposal_id,
      ["applying"],
      `"status" = 'applied', "decided_by" = ?, "decided_at" = ?`,
      [input.applied_by, input.applied_at]
    )
    const head = await this.headOf(
      sql,
      proposal.store_id,
      proposal.variant_id,
      proposal.region_id
    )
    try {
      const [row] = await sql.execute(
        `insert into "price_history" ("id", "store_id", "variant_id", "region_id", "currency", "old_minor", "new_minor", "proposal_id", "prev_history_id", "applied_by", "applied_at", "policy_version", "approval_id", "verification", "verified_minor")
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
        [
          generateEntityId(undefined, "phist"),
          proposal.store_id,
          proposal.variant_id,
          proposal.region_id,
          proposal.currency,
          input.old_minor,
          input.new_minor,
          proposal.id,
          head?.id ?? null,
          input.applied_by,
          input.applied_at,
          proposal.policy_version ?? "unknown",
          proposal.approval_id,
          input.verification,
          input.verified_minor,
        ]
      )
      return { proposal, history: toHistory(row) }
    } catch (e) {
      if ((e as { code?: string })?.code === "23505")
        throw new PricingError(
          "price_changed",
          409,
          "another change of this price was recorded at the same time"
        )
      throw e
    }
  }

  private async headOf(
    sql: Sql,
    store_id: string,
    variant_id: string,
    region_id: string | null
  ): Promise<HistoryEntry | null> {
    const [row] = await sql.execute(
      `select * from "price_history"
       where "store_id" = ? and "variant_id" = ? and coalesce("region_id", '') = ? and "deleted_at" is null
       order by "applied_at" desc, "created_at" desc, "id" desc limit 1`,
      [store_id, variant_id, region_id ?? ""]
    )
    return row ? toHistory(row) : null
  }

  /** The newest history entry of a price, or null. */
  @InjectManager()
  async latestHistory(
    store_id: string,
    variant_id: string,
    region_id: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<HistoryEntry | null> {
    need(store_id, "store")
    return this.headOf(
      sharedContext.manager as unknown as Sql,
      store_id,
      variant_id,
      region_id
    )
  }

  @InjectManager()
  async getHistory(
    store_id: string,
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<HistoryEntry> {
    need(store_id, "history entry")
    need(id, "history entry")
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "price_history" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!row) throw notFound("history entry")
    return toHistory(row)
  }

  @InjectManager()
  async listHistory(
    filter: {
      store_id: string
      variant_id?: string
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<HistoryEntry[]> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [need(filter.store_id, "store")]
    if (filter.variant_id !== undefined) {
      where.push(`"variant_id" = ?`)
      params.push(filter.variant_id)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "price_history" where ${where.join(" and ")}
       order by "applied_at" desc, "id" desc limit ? offset ?`,
      [...params, limitOf(filter.limit), offsetOf(filter.offset)]
    )
    return rows.map(toHistory)
  }

  // ----- alerts ------------------------------------------------------------------

  /** The newest proposal per price key, optionally for one store. */
  @InjectManager()
  async alertSnapshots(
    store_id: string | null = null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<AlertSnapshot[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("store_id", "variant_id", coalesce("region_id", ''))
         "id", "store_id", "variant_id", "region_id", "inputs", "cost_observed_at"
       from "price_proposal"
       where "deleted_at" is null and "status" <> 'rejected' ${store_id ? `and "store_id" = ?` : ""}
       order by "store_id", "variant_id", coalesce("region_id", ''), "created_at" desc, "id" desc`,
      store_id ? [store_id] : []
    )
    return rows.map((r) => ({
      store_id: r.store_id,
      variant_id: r.variant_id,
      region_id: r.region_id ?? null,
      proposal_id: r.id,
      inputs: json(r.inputs),
      cost_observed_at: new Date(r.cost_observed_at),
    }))
  }

  /**
   * Opens an alert, or refreshes `last_seen_at` of the open one with the same
   * dedupe key (`created: false`). The partial unique index decides a race.
   */
  @InjectManager()
  async raiseAlert(
    input: {
      store_id: string
      variant_id: string
      region_id: string | null
      kind: AlertKind
      severity: AlertSeverity
      dedupe_key: string
      details: Record<string, unknown>
      seen_at: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ alert: Alert; created: boolean }> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `insert into "pricing_alert" ("id", "store_id", "variant_id", "region_id", "kind", "severity", "status", "dedupe_key", "details", "first_seen_at", "last_seen_at")
       values (?, ?, ?, ?, ?, ?, 'open', ?, ?::jsonb, ?, ?)
       on conflict do nothing returning *`,
      [
        generateEntityId(undefined, "palert"),
        input.store_id,
        input.variant_id,
        input.region_id,
        input.kind,
        input.severity,
        input.dedupe_key,
        JSON.stringify(input.details),
        input.seen_at,
        input.seen_at,
      ]
    )
    if (row) return { alert: toAlert(row), created: true }
    const [open] = await sql.execute(
      `update "pricing_alert" set "last_seen_at" = ?, "details" = ?::jsonb, "updated_at" = now()
       where "dedupe_key" = ? and "status" = 'open' and "deleted_at" is null returning *`,
      [input.seen_at, JSON.stringify(input.details), input.dedupe_key]
    )
    return { alert: toAlert(open), created: false }
  }

  @InjectManager()
  async linkAlertException(
    alert_id: string,
    exception_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "pricing_alert" set "exception_id" = ?, "updated_at" = now() where "id" = ? and "exception_id" is null`,
      [exception_id, alert_id]
    )
  }

  /** Resolves the open alerts of a price whose kind is not in `still_open`. */
  @InjectManager()
  async resolveAlerts(
    key: { store_id: string; variant_id: string; region_id: string | null },
    still_open: AlertKind[],
    at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "pricing_alert" set "status" = 'resolved', "resolved_at" = ?, "updated_at" = now()
       where "store_id" = ? and "variant_id" = ? and coalesce("region_id", '') = ? and "status" = 'open'
       and "deleted_at" is null ${still_open.length ? `and "kind" not in (${still_open.map(() => "?").join(", ")})` : ""}
       returning "id"`,
      [at, key.store_id, key.variant_id, key.region_id ?? "", ...still_open]
    )
    return rows.length
  }

  /**
   * FINAL-03: the variants of `variant_ids` held in this store by an open
   * margin or cost alert (HOLD_ALERT_KINDS), in any region. Read errors
   * propagate, so callers refuse the sale (fail closed).
   */
  @InjectManager()
  async heldVariants(
    store_id: string,
    variant_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const store = need(store_id, "store")
    const ids = [...new Set(variant_ids)].filter(
      (v) => typeof v === "string" && v.length > 0
    )
    if (!ids.length) return []
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct "variant_id" from "pricing_alert"
       where "store_id" = ? and "status" = 'open' and "deleted_at" is null
         and "kind" in (${HOLD_ALERT_KINDS.map(() => "?").join(", ")})
         and "variant_id" in (${ids.map(() => "?").join(", ")})`,
      [store, ...HOLD_ALERT_KINDS, ...ids]
    )
    return rows.map((r) => String(r.variant_id))
  }

  /**
   * FINAL-03 (PROMPT-012 item 60): read-only order and refund counts of one
   * store created in `[since, until)` (no `until` = up to now; the alert run
   * passes a lagged window, IR-W2-273 L3): non-cancelled orders of its sales channel, and how
   * many of them have a net refund above zero in measurement_order_refund
   * (corrections are summed per order). Counts only, no order data.
   */
  @InjectManager()
  async refundRateStats(
    store_id: string,
    sales_channel_id: string,
    since: Date,
    until: Date | null = null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRateStats> {
    const store = need(store_id, "store")
    const channel = need(sales_channel_id, "sales channel")
    // IR-W2-273 L3: optional end (exclusive); an invalid window fails closed
    const valid = (d: unknown): d is Date =>
      d instanceof Date && !Number.isNaN(d.getTime())
    if (
      !valid(since) ||
      (until !== null && (!valid(until) || until.getTime() <= since.getTime()))
    )
      throw new PricingError("invalid_request", 400, "invalid refund window")
    const endSql = until === null ? "" : ` and "created_at" < ?`
    const bounds = until === null ? [since] : [since, until]
    const sql = sharedContext.manager as unknown as Sql
    const [o] = await sql.execute(
      `select count(*)::int as n from "order"
       where "sales_channel_id" = ? and "created_at" >= ?${endSql} and "status" <> 'canceled' and "deleted_at" is null`,
      [channel, ...bounds]
    )
    const [r] = await sql.execute(
      `select count(*)::int as n from (
         select "order_id" from "measurement_order_refund" mr
         where mr."store_id" = ? and mr."deleted_at" is null
           and mr."order_id" in (
             select "id" from "order"
             where "sales_channel_id" = ? and "created_at" >= ?${endSql} and "status" <> 'canceled' and "deleted_at" is null)
         group by mr."order_id" having sum(mr."gross_refund_minor"::numeric) > 0
       ) x`,
      [store, channel, ...bounds]
    )
    return { orders: Number(o?.n ?? 0), refunded_orders: Number(r?.n ?? 0) }
  }

  /**
   * FINAL-03: measured shipping cost per order line (newest entry per line)
   * in the recent window `[now - days, now]` and the prior window
   * `[now - 2 days, now - days)`: count and sum in minor units.
   */
  @InjectManager()
  async shippingStats(
    store_id: string,
    now: Date,
    window_days: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ShippingStats> {
    const store = need(store_id, "store")
    const day = 86_400_000
    const recentFrom = new Date(now.getTime() - window_days * day)
    const priorFrom = new Date(now.getTime() - 2 * window_days * day)
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select
         count(*) filter (where "entered_at" >= ?)::int as recent_count,
         coalesce(sum("value"::numeric) filter (where "entered_at" >= ?), 0)::bigint as recent_sum,
         count(*) filter (where "entered_at" < ?)::int as prior_count,
         coalesce(sum("value"::numeric) filter (where "entered_at" < ?), 0)::bigint as prior_sum
       from (
         select distinct on ("order_line_id") "entered_at", "value"
         from "measurement_entry"
         where "kind" = 'shipping_cost_minor' and "store_id" = ? and "deleted_at" is null
           and "entered_at" >= ? and "entered_at" <= ? and "value" ~ '^[0-9]{1,12}$'
         order by "order_line_id", "entered_at" desc, "id" desc
       ) l`,
      [recentFrom, recentFrom, recentFrom, recentFrom, store, priorFrom, now]
    )
    return {
      recent_count: Number(row?.recent_count ?? 0),
      recent_sum_minor: Number(row?.recent_sum ?? 0),
      prior_count: Number(row?.prior_count ?? 0),
      prior_sum_minor: Number(row?.prior_sum ?? 0),
    }
  }

  @InjectManager()
  async listAlerts(
    filter: {
      store_id: string
      status?: "open" | "resolved"
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Alert[]> {
    const where = [`a."store_id" = ?`, `a."deleted_at" is null`]
    const params: unknown[] = [need(filter.store_id, "store")]
    if (filter.status !== undefined) {
      where.push(`a."status" = ?`)
      params.push(filter.status)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select a.*, k."acknowledged_by", k."acknowledged_at" from "pricing_alert" a
       left join "pricing_alert_ack" k on k."alert_id" = a."id" and k."deleted_at" is null
       where ${where.join(" and ")}
       order by a."last_seen_at" desc, a."id" desc limit ? offset ?`,
      [...params, limitOf(filter.limit), offsetOf(filter.offset)]
    )
    return rows.map(toAlert)
  }

  /**
   * Records that `actor_id` acknowledged an alert of this store. One row per
   * alert: a repeat (also by another admin, or at the same time) returns the
   * first record with `created: false`. 404 when the alert is not this store's.
   */
  @InjectManager()
  async acknowledgeAlert(
    store_id: string,
    alert_id: string,
    actor_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ ack: AlertAck; created: boolean }> {
    const sql = sharedContext.manager as unknown as Sql
    const store = need(store_id, "store")
    const alert = need(alert_id, "alert")
    const [found] = await sql.execute(
      `select "id" from "pricing_alert" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [alert, store]
    )
    if (!found) throw notFound("alert")
    const [row] = await sql.execute(
      `insert into "pricing_alert_ack" ("id", "store_id", "alert_id", "acknowledged_by", "acknowledged_at")
       values (?, ?, ?, ?, clock_timestamp()) on conflict do nothing returning *`,
      [generateEntityId(undefined, "palack"), store, alert, actor_id]
    )
    if (row) return { ack: toAck(row), created: true }
    const [first] = await sql.execute(
      `select * from "pricing_alert_ack" where "alert_id" = ? and "store_id" = ? and "deleted_at" is null`,
      [alert, store]
    )
    return { ack: toAck(first), created: false }
  }

  // ----- competitor observations ---------------------------------------------------

  /**
   * Records rows from an authorised source (validated by the caller).
   * Idempotent per source, store, variant, reference and observation time.
   */
  @InjectManager()
  async recordObservations(
    store_id: string,
    source: { id: string; kind: "live" | "simulation" },
    rows: CompetitorRow[],
    recorded_at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    need(store_id, "store")
    const sql = sharedContext.manager as unknown as Sql
    let created = 0
    for (const r of rows) {
      const key = `${source.id}|${store_id}|${r.variant_id}|${r.source_ref}|${r.observed_at}`
      const out = await sql.execute(
        `insert into "competitor_observation" ("id", "store_id", "variant_id", "source_id", "source_ref", "kind", "price_minor", "currency", "observed_at", "idempotency_key", "recorded_at")
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing returning "id"`,
        [
          generateEntityId(undefined, "pcomp"),
          store_id,
          r.variant_id,
          source.id,
          r.source_ref,
          source.kind,
          r.price_minor,
          r.currency,
          r.observed_at,
          key,
          recorded_at,
        ]
      )
      created += out.length
    }
    return created
  }

  @InjectManager()
  async listObservations(
    filter: { store_id: string; variant_id?: string; limit?: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Observation[]> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [need(filter.store_id, "store")]
    if (filter.variant_id !== undefined) {
      where.push(`"variant_id" = ?`)
      params.push(filter.variant_id)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "competitor_observation" where ${where.join(" and ")}
       order by "observed_at" desc, "id" desc limit ?`,
      [...params, limitOf(filter.limit)]
    )
    return rows.map(toObservation)
  }

  // ----- cost profiles (SEC-W2-01) -----------------------------------------------

  /** Adds a store's cost profile (insert only; the newest row counts). */
  @InjectManager()
  async addCostProfile(
    input: Omit<CostProfile, "id" | "entered_at">,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostProfile> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `insert into "pricing_cost_profile" ("id", "store_id", "market", "currency", "rule_set", "components", "fee_schedule", "entered_by", "entered_at")
       values (?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, clock_timestamp()) returning *`,
      [
        generateEntityId(undefined, "pcprof"),
        need(input.store_id, "store"),
        input.market,
        input.currency,
        JSON.stringify(input.rule_set),
        JSON.stringify(input.components),
        input.fee_schedule === null ? null : JSON.stringify(input.fee_schedule),
        input.entered_by,
      ]
    )
    return toProfile(row)
  }

  /** The store's newest cost profile, or null. */
  @InjectManager()
  async latestCostProfile(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostProfile | null> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "pricing_cost_profile" where "store_id" = ? and "deleted_at" is null
       order by "entered_at" desc, "id" desc limit 1`,
      [need(store_id, "store")]
    )
    return row ? toProfile(row) : null
  }

  /** A store's cost profiles, newest first. */
  @InjectManager()
  async listCostProfiles(
    filter: { store_id: string; limit?: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CostProfile[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "pricing_cost_profile" where "store_id" = ? and "deleted_at" is null
       order by "entered_at" desc, "id" desc limit ?`,
      [need(filter.store_id, "store"), limitOf(filter.limit)]
    )
    return rows.map(toProfile)
  }

  // ----- experiments ---------------------------------------------------------------

  @InjectManager()
  async createExperiment(
    input: {
      store_id: string
      variant_id: string
      name: string
      metric: string
      arms: { label: string; price_minor: number }[]
      design: ExperimentDesign
      created_by: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Experiment> {
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `insert into "price_experiment" ("id", "store_id", "variant_id", "name", "metric", "arms", "design", "status", "created_by")
       values (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 'design', ?) returning *`,
      [
        generateEntityId(undefined, "pexp"),
        need(input.store_id, "store"),
        input.variant_id,
        input.name,
        input.metric,
        JSON.stringify(input.arms),
        JSON.stringify(input.design),
        input.created_by,
      ]
    )
    return toExperiment(row)
  }

  @InjectManager()
  async getExperiment(
    store_id: string,
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Experiment> {
    need(store_id, "experiment")
    need(id, "experiment")
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "price_experiment" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [id, store_id]
    )
    if (!row) throw notFound("experiment")
    return toExperiment(row)
  }

  @InjectManager()
  async listExperiments(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Experiment[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "price_experiment" where "store_id" = ? and "deleted_at" is null order by "created_at" desc, "id" desc limit 200`,
      [need(store_id, "store")]
    )
    return rows.map(toExperiment)
  }

  @InjectManager()
  async cancelExperiment(
    store_id: string,
    id: string,
    actor_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Experiment> {
    const current = await this.getExperiment(store_id, id, sharedContext)
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `update "price_experiment" set "status" = 'cancelled', "cancelled_by" = ?, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "status" = 'design' and "deleted_at" is null returning *`,
      [actor_id, current.id, store_id]
    )
    if (!row)
      throw new PricingError(
        "experiment_not_open",
        409,
        "the experiment is not in design"
      )
    return toExperiment(row)
  }
}

export default PricingModuleService
