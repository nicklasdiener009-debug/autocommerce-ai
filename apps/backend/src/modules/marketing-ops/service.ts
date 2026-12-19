import type { Context } from "@medusajs/framework/types"
import { coolingUntil } from "../../lib/governance/self-confirm"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  assertTransition,
  campaignIdempotencyKey,
  type CampaignState,
  type SubmissionAttempt,
} from "../../lib/marketing-channels/states"
import {
  assertCampaignRange,
  type BudgetVersion,
} from "../../lib/marketing-ops/budget"
import {
  ConsentRuleError,
  currentConsent,
  nextConsent,
  type ConsentRecord,
  type ConsentStep,
} from "../../lib/marketing-ops/consent"
import type {
  ConsentPurpose,
  ConsentStatus,
  SuppressionReason,
} from "../../lib/marketing-ops/types"
import {
  conflict,
  customerOnlyConfirm,
  forbiddenWrite,
  invalid,
  notFound,
  selfApproval,
  MarketingOpsError,
} from "./errors"
import Campaign from "./models/campaign"
import CampaignEvent from "./models/campaign-event"
import Creative from "./models/creative"
import MarketingConsent from "./models/marketing-consent"
import MarketingPlan from "./models/marketing-plan"
import MarketingProposal from "./models/marketing-proposal"
import ProviderConversion from "./models/provider-conversion"
import Suppression from "./models/suppression"
import {
  CUSTOMER_RECORDED_BY,
  actorSchema,
  aggregateInput,
  consentActorSchema,
  campaignInput,
  campaignStatus,
  check,
  claimInput,
  creativeInput,
  json,
  planInput,
  purposeSchema,
  requireId,
  subjectKeySchema,
  suppressionReason,
  type Actor,
  type ConsentActor,
  type AggregateInput,
  type CampaignInput,
  type ClaimInput,
  type CreativeInput,
  type PlanInput,
} from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

const refuse = async (..._a: unknown[]): Promise<never> => {
  throw forbiddenWrite()
}

// ----- row types -------------------------------------------------------------

export type PlanRow = {
  id: string
  store_id: string
  product_id: string
  link_id: string
  variant_id: string
  market: string
  objective: string
  channels: string[]
  status: "draft" | "approved" | "retired"
  economics: Record<string, unknown>
  validation_run_id: string
  kind: string
  created_by: string
  approved_by: string | null
  approved_at: Date | null
  created_at: Date
}

export type CreativeRow = {
  id: string
  store_id: string
  plan_id: string
  product_id: string
  channel: string
  locale: string
  headline: string
  body: string
  claims: { key: string; value: string | number | boolean }[]
  origin: "human" | "ai_suggested"
  drafted_by_type: string
  drafted_by_id: string
  source_facts: Record<string, unknown>
  facts_hash: string
  check: { passed?: boolean } & Record<string, unknown>
  status: "draft" | "checked" | "approved" | "rejected"
  decided_by: string | null
  decided_at: Date | null
  created_at: Date
}

export type CampaignRow = {
  id: string
  store_id: string
  plan_id: string
  channel: string
  market: string
  name: string
  status: CampaignState
  version: number
  provider_key: string
  external_campaign_ref: string | null
  adapter_id: string
  kind: string
  daily_minor: number
  currency: string
  start_day: string
  end_day: string
  creative_ids: string[]
  audience: Record<string, unknown> | null
  attempts: SubmissionAttempt[]
  governance_seq: number
  budget_versions: BudgetVersion[]
  last_reconcile: Record<string, unknown> | null
  approval_request_id: string | null
  reviewed_by: string | null
  approved_by: string | null
  approved_at: Date | null
  created_by: string
  status_changed_at: Date
  created_at: Date
}

export type CampaignEventRow = {
  id: string
  campaign_id: string
  type: string
  from_status: string | null
  to_status: string | null
  actor_type: string
  actor_id: string
  data: Record<string, unknown>
  created_at: Date
}

export type ConversionRow = {
  id: string
  store_id: string
  campaign_id: string
  channel: string
  record_type: "aggregate" | "order_claim"
  order_id: string | null
  period_from: string | null
  period_to: string | null
  conversions: number
  value_minor: number
  currency: string
  kind: "mock" | "live"
  source: "provider_reported"
  observed_at: Date
}

export type ProposalRow = {
  id: string
  store_id: string
  plan_id: string
  campaign_id: string | null
  type: "recommendation" | "experiment"
  body: Record<string, unknown>
  status: "proposal"
  created_by: string
  created_at: Date
}

/** Fields `applyCampaign` may change besides `status`. */
export type CampaignPatch = Partial<
  Pick<
    CampaignRow,
    | "attempts"
    | "governance_seq"
    | "budget_versions"
    | "external_campaign_ref"
    | "last_reconcile"
    | "approval_request_id"
    | "reviewed_by"
    | "approved_by"
    | "approved_at"
    | "audience"
    | "daily_minor"
  >
>
const PATCH_FIELDS: (keyof CampaignPatch)[] = [
  "attempts",
  "governance_seq",
  "budget_versions",
  "external_campaign_ref",
  "last_reconcile",
  "approval_request_id",
  "reviewed_by",
  "approved_by",
  "approved_at",
  "audience",
  "daily_minor",
]
const JSON_FIELDS = new Set([
  "attempts",
  "budget_versions",
  "last_reconcile",
  "audience",
])

export type CampaignChange = {
  /** The status the caller read; the change applies only if it is still current. */
  expect_status: CampaignState
  /** New status (a transition the 8.1 machine allows); omitted: status unchanged. */
  to?: CampaignState
  /** The governance sequence the caller read; guards concurrent governed calls. */
  expect_governance_seq?: number
  patch?: CampaignPatch
  event: { type: string; actor: Actor; data?: Record<string, unknown> }
  /** Time of the change (the workflow clock); default: the database time. */
  at?: Date
}

const d = (v: unknown) => (v ? new Date(v as string) : null)
const num = (v: unknown) => Number(v)

const toPlan = (r: any): PlanRow => ({
  id: r.id,
  store_id: r.store_id,
  product_id: r.product_id,
  link_id: r.link_id,
  variant_id: r.variant_id,
  market: r.market,
  objective: r.objective,
  channels: json(r.channels),
  status: r.status,
  economics: json(r.economics),
  validation_run_id: r.validation_run_id,
  kind: r.kind,
  created_by: r.created_by,
  approved_by: r.approved_by ?? null,
  approved_at: d(r.approved_at),
  created_at: new Date(r.created_at),
})
const toCreative = (r: any): CreativeRow => ({
  id: r.id,
  store_id: r.store_id,
  plan_id: r.plan_id,
  product_id: r.product_id,
  channel: r.channel,
  locale: r.locale,
  headline: r.headline,
  body: r.body,
  claims: json(r.claims),
  origin: r.origin,
  drafted_by_type: r.drafted_by_type,
  drafted_by_id: r.drafted_by_id,
  source_facts: json(r.source_facts),
  facts_hash: r.facts_hash,
  check: json(r.check),
  status: r.status,
  decided_by: r.decided_by ?? null,
  decided_at: d(r.decided_at),
  created_at: new Date(r.created_at),
})
const toCampaign = (r: any): CampaignRow => ({
  id: r.id,
  store_id: r.store_id,
  plan_id: r.plan_id,
  channel: r.channel,
  market: r.market,
  name: r.name,
  status: r.status,
  version: num(r.version),
  provider_key: r.provider_key,
  external_campaign_ref: r.external_campaign_ref ?? null,
  adapter_id: r.adapter_id,
  kind: r.kind,
  daily_minor: num(r.daily_minor),
  currency: r.currency,
  start_day: r.start_day,
  end_day: r.end_day,
  creative_ids: json(r.creative_ids),
  audience: json(r.audience) ?? null,
  attempts: json(r.attempts) ?? [],
  governance_seq: num(r.governance_seq),
  budget_versions: json(r.budget_versions) ?? [],
  last_reconcile: json(r.last_reconcile) ?? null,
  approval_request_id: r.approval_request_id ?? null,
  reviewed_by: r.reviewed_by ?? null,
  approved_by: r.approved_by ?? null,
  approved_at: d(r.approved_at),
  created_by: r.created_by,
  status_changed_at: new Date(r.status_changed_at),
  created_at: new Date(r.created_at),
})
const toEvent = (r: any): CampaignEventRow => ({
  id: r.id,
  campaign_id: r.campaign_id,
  type: r.type,
  from_status: r.from_status ?? null,
  to_status: r.to_status ?? null,
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  data: json(r.data) ?? {},
  created_at: new Date(r.created_at),
})
const toConversion = (r: any): ConversionRow => ({
  id: r.id,
  store_id: r.store_id,
  campaign_id: r.campaign_id,
  channel: r.channel,
  record_type: r.record_type,
  order_id: r.order_id ?? null,
  period_from: r.period_from ?? null,
  period_to: r.period_to ?? null,
  conversions: num(r.conversions),
  value_minor: num(r.value_minor),
  currency: r.currency,
  kind: r.kind,
  source: r.source,
  observed_at: new Date(r.observed_at),
})
const toProposal = (r: any): ProposalRow => ({
  id: r.id,
  store_id: r.store_id,
  plan_id: r.plan_id,
  campaign_id: r.campaign_id ?? null,
  type: r.type,
  body: json(r.body),
  status: r.status,
  created_by: r.created_by,
  created_at: new Date(r.created_at),
})

const page = (p: { limit?: number; offset?: number } = {}) => ({
  limit: Math.min(Math.max(Math.trunc(p.limit ?? 50), 1), 100),
  offset: Math.min(Math.max(Math.trunc(p.offset ?? 0), 0), 1_000_000),
})
const LIST_CHUNK = 1000

/**
 * SEC-0915-21: a `confirmed` row counts only when the person confirmed it
 * (recorded by a customer actor). Anything else reads as `pending` without
 * a token, so it is never eligible and cannot be confirmed by its old token.
 */
const TRUSTED_STATUS = `(case when "status" = 'confirmed' and "recorded_by" not like '${CUSTOMER_RECORDED_BY}%' then 'pending' else "status" end)`

/**
 * Marketing operations storage (commerce-operations.md 8.3 DRAFT, brief
 * AG-013-02). Every method takes the store scope and filters by it in SQL: a
 * record of store A is invisible and immutable from store B (404). The
 * service decides nothing that needs another module: governance, the channel
 * adapters, validation facts and order facts are used by the workflows in
 * the app container, which pass the results in. Generated CRUD writers are
 * disabled; reads stay available.
 */
/** B168-04b: the author's own approval needs self-confirm after the cooling-off. */
function assertSelfConfirm(
  opts: { self_confirmed?: boolean },
  created_at: Date
): void {
  if (!opts.self_confirmed) throw selfApproval()
  const until = coolingUntil(new Date(created_at))
  if (new Date() < until)
    throw new MarketingOpsError(
      "cooling_off_active",
      409,
      `self-confirm is possible from ${until.toISOString()}`
    )
}

class MarketingOpsModuleService extends MedusaService({
  MarketingPlan,
  Campaign,
  CampaignEvent,
  MarketingConsent,
  Suppression,
  ProviderConversion,
  Creative,
  MarketingProposal,
}) {
  createMarketingPlans = refuse
  updateMarketingPlans = refuse
  deleteMarketingPlans = refuse
  softDeleteMarketingPlans = refuse
  restoreMarketingPlans = refuse
  createCampaigns = refuse
  updateCampaigns = refuse
  deleteCampaigns = refuse
  softDeleteCampaigns = refuse
  restoreCampaigns = refuse
  createCampaignEvents = refuse
  updateCampaignEvents = refuse
  deleteCampaignEvents = refuse
  softDeleteCampaignEvents = refuse
  restoreCampaignEvents = refuse
  createMarketingConsents = refuse
  updateMarketingConsents = refuse
  deleteMarketingConsents = refuse
  softDeleteMarketingConsents = refuse
  restoreMarketingConsents = refuse
  createSuppressions = refuse
  updateSuppressions = refuse
  deleteSuppressions = refuse
  softDeleteSuppressions = refuse
  restoreSuppressions = refuse
  createProviderConversions = refuse
  updateProviderConversions = refuse
  deleteProviderConversions = refuse
  softDeleteProviderConversions = refuse
  restoreProviderConversions = refuse
  createCreatives = refuse
  updateCreatives = refuse
  deleteCreatives = refuse
  softDeleteCreatives = refuse
  restoreCreatives = refuse
  createMarketingProposals = refuse
  updateMarketingProposals = refuse
  deleteMarketingProposals = refuse
  softDeleteMarketingProposals = refuse
  restoreMarketingProposals = refuse

  // ----- plans -------------------------------------------------------------------

  /** Creates a draft plan; the same idempotency key returns the first plan (`created: false`). */
  @InjectTransactionManager()
  async createPlan(
    store_id: string,
    input: PlanInput,
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ plan: PlanRow; created: boolean }> {
    const store = requireId(store_id, "store_id")
    const v = check(planInput, input, "plan")
    const a = check(actorSchema, actor, "actor")
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `insert into "marketing_plan" ("id", "store_id", "product_id", "link_id", "variant_id", "market", "objective", "channels", "status", "economics", "validation_run_id", "kind", "idempotency_key", "created_by")
       values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, 'draft', ?::jsonb, ?, 'simulation', ?, ?)
       on conflict ("store_id", "idempotency_key") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "mplan"),
        store,
        v.product_id,
        v.link_id,
        v.variant_id,
        v.market,
        v.objective,
        JSON.stringify([...new Set(v.channels)]),
        JSON.stringify(v.economics),
        v.validation_run_id,
        v.idempotency_key,
        `${a.type}:${a.id}`,
      ]
    )
    if (rows[0]) return { plan: toPlan(rows[0]), created: true }
    const existing = await sql.execute(
      `select * from "marketing_plan" where "store_id" = ? and "idempotency_key" = ? and "deleted_at" is null`,
      [store, v.idempotency_key]
    )
    return { plan: toPlan(existing[0]), created: false }
  }

  @InjectManager()
  async getPlan(
    store_id: string,
    plan_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PlanRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_plan" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [requireId(plan_id, "plan_id"), requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("plan")
    return toPlan(rows[0])
  }

  @InjectManager()
  async listPlans(
    store_id: string,
    filter: { status?: string; product_id?: string } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ plans: PlanRow[]; count: number }> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.status) {
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    if (filter.product_id) {
      where.push(`"product_id" = ?`)
      params.push(requireId(filter.product_id, "product_id"))
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select *, count(*) over() as "total" from "marketing_plan" where ${where.join(" and ")}
       order by "created_at" desc, "id" desc limit ${limit} offset ${offset}`,
      params
    )
    return { plans: rows.map(toPlan), count: rows[0] ? num(rows[0].total) : 0 }
  }

  /** Admin decision on a plan: draft → approved, draft or approved → retired. */
  @InjectTransactionManager()
  async decidePlan(
    store_id: string,
    plan_id: string,
    decision: "approved" | "retired",
    user_id: string,
    opts: { self_confirmed?: boolean } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PlanRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    if (decision === "approved") {
      // Four-eyes (SEC-W2-07): the author never approves their own plan in
      // one step; B168-04b self-confirm after the cooling-off is the way for
      // a single owner (the route has checked the password again).
      const current = await this.getPlan(store_id, plan_id, sharedContext)
      if (current.created_by === `admin:${requireId(user_id, "user_id")}`)
        assertSelfConfirm(opts, current.created_at)
    }
    const from = decision === "approved" ? ["draft"] : ["draft", "approved"]
    const rows = await sql.execute(
      `update "marketing_plan" set "status" = ?, "approved_by" = case when ? = 'approved' then ? else "approved_by" end,
         "approved_at" = case when ? = 'approved' then now() else "approved_at" end, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "deleted_at" is null and "status" in (${from.map(() => "?").join(", ")}) returning *`,
      [
        decision,
        decision,
        requireId(user_id, "user_id"),
        decision,
        requireId(plan_id, "plan_id"),
        requireId(store_id, "store_id"),
        ...from,
      ]
    )
    if (rows[0]) return toPlan(rows[0])
    await this.getPlan(store_id, plan_id, sharedContext) // 404 for another store
    throw conflict("invalid_plan_status", `plan cannot become ${decision}`)
  }

  // ----- creatives ---------------------------------------------------------------

  /**
   * Stores a creative with its provenance and claim check. A creative whose
   * check passed is `checked` (ready for an admin decision); one with a
   * blocker stays `draft` and cannot be approved.
   */
  @InjectTransactionManager()
  async createCreative(
    store_id: string,
    input: CreativeInput,
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CreativeRow> {
    const store = requireId(store_id, "store_id")
    const v = check(creativeInput, input, "creative")
    const a = check(actorSchema, actor, "actor")
    const sql = sharedContext.transactionManager as unknown as Sql
    const plan = await sql.execute(
      `select * from "marketing_plan" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [v.plan_id, store]
    )
    if (!plan[0]) throw notFound("plan")
    if (plan[0].status === "retired") {
      throw conflict("plan_retired", "plan is retired")
    }
    const rows = await sql.execute(
      `insert into "marketing_creative" ("id", "store_id", "plan_id", "product_id", "channel", "locale", "headline", "body", "claims", "origin", "drafted_by_type", "drafted_by_id", "source_facts", "facts_hash", "check", "status")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?::jsonb, ?, ?::jsonb, ?) returning *`,
      [
        generateEntityId(undefined, "mcre"),
        store,
        v.plan_id,
        plan[0].product_id,
        v.channel,
        v.locale,
        v.headline,
        v.body,
        JSON.stringify(v.claims),
        v.origin,
        a.type,
        a.id,
        JSON.stringify(v.source_facts),
        v.facts_hash,
        JSON.stringify(v.check),
        v.check.passed === true ? "checked" : "draft",
      ]
    )
    return toCreative(rows[0])
  }

  @InjectManager()
  async getCreative(
    store_id: string,
    creative_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CreativeRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_creative" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [requireId(creative_id, "creative_id"), requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("creative")
    return toCreative(rows[0])
  }

  @InjectManager()
  async creativesOfPlan(
    store_id: string,
    plan_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CreativeRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_creative" where "store_id" = ? and "plan_id" = ? and "deleted_at" is null
       order by "created_at" asc, "id" asc limit 500`,
      [requireId(store_id, "store_id"), requireId(plan_id, "plan_id")]
    )
    return rows.map(toCreative)
  }

  /** Admin decision: only a `checked` creative (no blocker) can be approved. */
  @InjectTransactionManager()
  async decideCreative(
    store_id: string,
    creative_id: string,
    decision: "approved" | "rejected",
    user_id: string,
    opts: { self_confirmed?: boolean } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CreativeRow> {
    const from = decision === "approved" ? ["checked"] : ["draft", "checked"]
    const sql = sharedContext.transactionManager as unknown as Sql
    if (decision === "approved") {
      // Four-eyes (SEC-W2-07): whoever drafted a creative never approves it.
      const current = await this.getCreative(
        store_id,
        creative_id,
        sharedContext
      )
      if (
        current.drafted_by_type === "admin" &&
        current.drafted_by_id === requireId(user_id, "user_id")
      ) {
        assertSelfConfirm(opts, current.created_at)
      }
    }
    const rows = await sql.execute(
      `update "marketing_creative" set "status" = ?, "decided_by" = ?, "decided_at" = now(), "updated_at" = now()
       where "id" = ? and "store_id" = ? and "deleted_at" is null and "status" in (${from.map(() => "?").join(", ")}) returning *`,
      [
        decision,
        requireId(user_id, "user_id"),
        requireId(creative_id, "creative_id"),
        requireId(store_id, "store_id"),
        ...from,
      ]
    )
    if (rows[0]) return toCreative(rows[0])
    const current = await this.getCreative(store_id, creative_id, sharedContext)
    throw conflict(
      decision === "approved" && current.status === "draft"
        ? "claims_check_failed"
        : "invalid_creative_status",
      `creative is ${current.status}`
    )
  }

  // ----- campaigns ---------------------------------------------------------------

  /**
   * Creates a `draft` campaign for an approved plan of the same store, on a
   * channel the plan names, in the plan's currency, with approved creatives
   * of that plan and channel. The same idempotency key returns the first one.
   */
  @InjectTransactionManager()
  async createCampaign(
    store_id: string,
    input: CampaignInput,
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ campaign: CampaignRow; created: boolean }> {
    const store = requireId(store_id, "store_id")
    const v = check(campaignInput, input, "campaign")
    const a = check(actorSchema, actor, "actor")
    try {
      assertCampaignRange(v.start_day, v.end_day)
    } catch {
      throw invalid(
        "start_day and end_day must be a range of 1 to 90 days",
        "invalid_range"
      )
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const existing = await sql.execute(
      `select * from "marketing_campaign" where "store_id" = ? and "idempotency_key" = ? and "deleted_at" is null`,
      [store, v.idempotency_key]
    )
    if (existing[0])
      return { campaign: toCampaign(existing[0]), created: false }
    const plans = await sql.execute(
      `select * from "marketing_plan" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [v.plan_id, store]
    )
    if (!plans[0]) throw notFound("plan")
    const plan = toPlan(plans[0])
    if (plan.status !== "approved") {
      throw conflict("plan_not_approved", "the plan must be approved first")
    }
    if (!plan.channels.includes(v.channel)) {
      throw invalid(
        "the plan does not name this channel",
        "channel_not_in_plan"
      )
    }
    if (plan.economics.currency !== v.currency) {
      throw invalid("currency differs from the plan", "currency_mismatch")
    }
    const ids = [...new Set(v.creative_ids)]
    const creatives = await sql.execute(
      `select "id" from "marketing_creative" where "store_id" = ? and "plan_id" = ? and "channel" = ? and "status" = 'approved'
         and "deleted_at" is null and "id" in (${ids.map(() => "?").join(", ")})`,
      [store, plan.id, v.channel, ...ids]
    )
    if (creatives.length !== ids.length) {
      throw invalid(
        "every creative must be approved and belong to this plan and channel",
        "creative_not_approved"
      )
    }
    const id = generateEntityId(undefined, "mcamp")
    const rows = await sql.execute(
      `insert into "marketing_campaign" ("id", "store_id", "plan_id", "channel", "market", "name", "status", "version", "provider_key", "adapter_id", "kind", "daily_minor", "currency", "start_day", "end_day", "creative_ids", "attempts", "governance_seq", "budget_versions", "idempotency_key", "created_by", "status_changed_at")
       values (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, 'simulation', ?, ?, ?, ?, ?::jsonb, '[]'::jsonb, 0, '[]'::jsonb, ?, ?, now()) returning *`,
      [
        id,
        store,
        plan.id,
        v.channel,
        plan.market,
        v.name,
        campaignIdempotencyKey(id, 1),
        v.adapter_id,
        v.daily_minor,
        v.currency,
        v.start_day,
        v.end_day,
        JSON.stringify(ids),
        v.idempotency_key,
        `${a.type}:${a.id}`,
      ]
    )
    await this.insertEvent(sql, store, id, {
      type: "created",
      from: null,
      to: "draft",
      actor: a,
      data: { channel: v.channel, adapter_id: v.adapter_id },
    })
    return { campaign: toCampaign(rows[0]), created: true }
  }

  @InjectManager()
  async getCampaign(
    store_id: string,
    campaign_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CampaignRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_campaign" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [requireId(campaign_id, "campaign_id"), requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("campaign")
    return toCampaign(rows[0])
  }

  @InjectManager()
  async findCampaigns(
    store_id: string | null,
    filter: { status?: string[]; plan_id?: string } = {},
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ campaigns: CampaignRow[]; count: number }> {
    const where = [`"deleted_at" is null`]
    const params: unknown[] = []
    // store_id null only for the system sweep job, never for a route.
    if (store_id !== null) {
      where.push(`"store_id" = ?`)
      params.push(requireId(store_id, "store_id"))
    }
    if (filter.status?.length) {
      const st = filter.status.map((s) => check(campaignStatus, s, "status"))
      where.push(`"status" in (${st.map(() => "?").join(", ")})`)
      params.push(...st)
    }
    if (filter.plan_id) {
      where.push(`"plan_id" = ?`)
      params.push(requireId(filter.plan_id, "plan_id"))
    }
    const { limit, offset } = page(p)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select *, count(*) over() as "total" from "marketing_campaign" where ${where.join(" and ")}
       order by "created_at" desc, "id" desc limit ${limit} offset ${offset}`,
      params
    )
    return {
      campaigns: rows.map(toCampaign),
      count: rows[0] ? num(rows[0].total) : 0,
    }
  }

  /**
   * One page of the system sweep (SEC-0915-22): every store's campaigns that
   * still need work, i.e. `active`, or `paused`, `completed` or `cancelled`
   * with a committed (unsettled) budget version. Oldest first by
   * (`created_at`, `id`) with a keyset cursor, so a long run sees each
   * campaign once even while syncs update rows. The cursor keeps the
   * database's full timestamp precision (text). Never used by a route.
   */
  @InjectManager()
  async sweepPage(
    after: string | null,
    limit = 100,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ campaigns: CampaignRow[]; next: string | null }> {
    const n = Math.min(Math.max(Math.trunc(limit), 1), 500)
    const params: unknown[] = []
    let cursor = ""
    if (after !== null) {
      const sep = typeof after === "string" ? after.lastIndexOf("|") : -1
      if (sep < 1 || Number.isNaN(Date.parse(after.slice(0, sep)))) {
        throw invalid("cursor is invalid")
      }
      cursor = `and ("created_at", "id") > (?::timestamptz, ?)`
      params.push(
        after.slice(0, sep),
        requireId(after.slice(sep + 1), "cursor")
      )
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select *, "created_at"::text as "sweep_at" from "marketing_campaign"
       where "deleted_at" is null
       and ("status" = 'active' or ("status" in ('paused', 'completed', 'cancelled')
         and exists (select 1 from jsonb_array_elements("budget_versions") v where v->>'state' = 'committed')))
       ${cursor}
       order by "created_at" asc, "id" asc limit ${n}`,
      params
    )
    const last = rows[rows.length - 1]
    return {
      campaigns: rows.map(toCampaign),
      next: rows.length === n ? `${last.sweep_at}|${last.id}` : null,
    }
  }

  @InjectManager()
  async campaignHistory(
    store_id: string,
    campaign_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CampaignEventRow[]> {
    await this.getCampaign(store_id, campaign_id, sharedContext)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_campaign_event" where "campaign_id" = ? and "store_id" = ? and "deleted_at" is null
       order by "created_at" asc, "id" asc limit 1000`,
      [campaign_id, store_id]
    )
    return rows.map(toEvent)
  }

  /**
   * The only way a campaign changes: conditional on the status (and the
   * governance sequence) the caller read, a transition the 8.1 machine
   * allows, whitelisted fields, and an audit event in the same transaction.
   * A stale read answers 409 `state_conflict` and changes nothing.
   */
  @InjectTransactionManager()
  async applyCampaign(
    store_id: string,
    campaign_id: string,
    change: CampaignChange,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CampaignRow> {
    const store = requireId(store_id, "store_id")
    const id = requireId(campaign_id, "campaign_id")
    const from = check(campaignStatus, change?.expect_status, "expect_status")
    const to =
      change.to === undefined ? from : check(campaignStatus, change.to, "to")
    const actor = check(actorSchema, change.event?.actor, "actor")
    if (to !== from) {
      try {
        assertTransition(from, to)
      } catch {
        throw conflict(
          "invalid_transition",
          `invalid_transition: ${from} -> ${to}`
        )
      }
    }
    const sets = [`"status" = ?`, `"updated_at" = now()`]
    const params: unknown[] = [to]
    if (to !== from) {
      if (
        change.at !== undefined &&
        !(change.at instanceof Date && !Number.isNaN(change.at.getTime()))
      ) {
        throw invalid("at is invalid")
      }
      sets.push(`"status_changed_at" = coalesce(?::timestamptz, now())`)
      params.push(change.at ?? null)
    }
    for (const f of PATCH_FIELDS) {
      if (change.patch && f in change.patch) {
        const value = (change.patch as Record<string, unknown>)[f]
        sets.push(JSON_FIELDS.has(f) ? `"${f}" = ?::jsonb` : `"${f}" = ?`)
        params.push(JSON_FIELDS.has(f) ? JSON.stringify(value ?? null) : value)
      }
    }
    const where = [
      `"id" = ?`,
      `"store_id" = ?`,
      `"status" = ?`,
      `"deleted_at" is null`,
    ]
    params.push(id, store, from)
    if (change.expect_governance_seq !== undefined) {
      where.push(`"governance_seq" = ?`)
      params.push(change.expect_governance_seq)
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `update "marketing_campaign" set ${sets.join(", ")} where ${where.join(" and ")} returning *`,
      params
    )
    if (!rows[0]) {
      const exists = await sql.execute(
        `select "status" from "marketing_campaign" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
        [id, store]
      )
      if (!exists[0]) throw notFound("campaign")
      throw conflict("state_conflict", `campaign is ${exists[0].status}`)
    }
    await this.insertEvent(sql, store, id, {
      type: change.event.type,
      from,
      to,
      actor,
      data: change.event.data ?? {},
    })
    return toCampaign(rows[0])
  }

  /** Records an audit event without changing the campaign (drift findings, refused calls). */
  @InjectTransactionManager()
  async recordCampaignEvent(
    store_id: string,
    campaign_id: string,
    event: { type: string; actor: Actor; data?: Record<string, unknown> },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `select "status" from "marketing_campaign" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [requireId(campaign_id, "campaign_id"), requireId(store_id, "store_id")]
    )
    if (!rows[0]) throw notFound("campaign")
    await this.insertEvent(sql, store_id, campaign_id, {
      type: event.type,
      from: rows[0].status,
      to: rows[0].status,
      actor: check(actorSchema, event.actor, "actor"),
      data: event.data ?? {},
    })
  }

  private async insertEvent(
    sql: Sql,
    store_id: string,
    campaign_id: string,
    e: {
      type: string
      from: string | null
      to: string | null
      actor: Actor
      data: Record<string, unknown>
    }
  ) {
    if (!/^[a-z][a-z0-9_.]{0,63}$/.test(e.type))
      throw invalid("event type is invalid")
    await sql.execute(
      `insert into "marketing_campaign_event" ("id", "store_id", "campaign_id", "type", "from_status", "to_status", "actor_type", "actor_id", "data")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`,
      [
        generateEntityId(undefined, "mcev"),
        store_id,
        campaign_id,
        e.type,
        e.from,
        e.to,
        e.actor.type,
        e.actor.id,
        JSON.stringify(e.data),
      ]
    )
  }

  // ----- consent and suppression -------------------------------------------------

  /**
   * Applies one consent step (request, confirm, withdraw) for one subject,
   * serialised per subject with an advisory lock. Rule errors (invalid
   * token, not pending, expired) answer 400 and write nothing.
   *
   * `simulated` (SEC-W2-02) marks request and confirm rows made while the
   * confirmation mail is mock only: a live step ignores simulated rows, and
   * live reads (`consentStatuses` without `include_simulated`) never count
   * them. A confirm ignores the flag it is given and confirms the newest
   * request row as it is, copying that row's flag. A withdrawal is always real: it reads every row and is stored with
   * `simulated = false`, so a live send honours it.
   *
   * SEC-0915-21: only a `customer` actor (the storefront confirmation link)
   * may confirm; an admin, a secret API key or an agent gets 403 and writes
   * nothing. They may record a request or a withdrawal. A `confirmed` row
   * not recorded by a customer (made before this fix) never counts.
   */
  @InjectTransactionManager()
  async consentStep(
    store_id: string,
    subject_key: string,
    purpose: ConsentPurpose,
    step: ConsentStep,
    actor: ConsentActor,
    evidence_ref: string | null = null,
    simulated = true,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ status: ConsentStatus; written: boolean }> {
    const store = requireId(store_id, "store_id")
    const subject = check(subjectKeySchema, subject_key, "subject_key")
    const p = check(purposeSchema, purpose, "purpose")
    const a = check(consentActorSchema, actor, "actor")
    if ((step?.kind === "confirm") !== (a.type === "customer")) {
      // A customer only confirms; everyone else never does (SEC-0915-21).
      if (step?.kind === "confirm") throw customerOnlyConfirm()
      throw invalid("a customer only confirms", "invalid_actor")
    }
    if (
      evidence_ref !== null &&
      (typeof evidence_ref !== "string" ||
        !/^[A-Za-z0-9_:.-]{1,200}$/.test(evidence_ref))
    ) {
      throw invalid("evidence_ref is invalid")
    }
    if (typeof simulated !== "boolean") throw invalid("simulated is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    return this.consentStep_(
      sql,
      store,
      subject,
      p,
      step,
      a,
      evidence_ref,
      simulated
    )
  }

  private async consentStep_(
    sql: Sql,
    store: string,
    subject: string,
    purpose: ConsentPurpose,
    step: ConsentStep,
    actor: ConsentActor,
    evidence_ref: string | null,
    simulated: boolean
  ): Promise<{ status: ConsentStatus; written: boolean }> {
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `marketing_consent:${store}:${subject}:${purpose}`,
    ])
    const rows = await sql.execute(
      `select ${TRUSTED_STATUS} as "status", "source", "token_hash", "recorded_at", "simulated" from "marketing_consent"
       where "store_id" = ? and "subject_key" = ? and "purpose" = ? and "deleted_at" is null
       ${step.kind === "request" && !simulated ? `and "simulated" = false` : ""}
       order by "recorded_at" desc, "id" desc limit 1`,
      [store, subject, purpose]
    )
    const current: ConsentRecord | null = rows[0]
      ? {
          status: rows[0].status,
          source: rows[0].source,
          token_hash: rows[0].token_hash ?? null,
          recorded_at: new Date(rows[0].recorded_at),
        }
      : null
    // A confirm follows the request it confirms (its row's own flag), so a
    // pause or a switch flip between request and confirm never strands a link.
    const real =
      step.kind === "withdraw" ||
      (step.kind === "confirm" ? rows[0]?.simulated === false : !simulated)
    const now = new Date()
    let next
    try {
      next = nextConsent(currentConsent(current ? [current] : []), step, now)
    } catch (e) {
      if (e instanceof ConsentRuleError) {
        throw new MarketingOpsError(e.code, 400, e.message)
      }
      throw e
    }
    if (!next.write) return { status: next.status, written: false }
    // recorded_at rises strictly per subject, so "newest wins" has no ties.
    const at =
      current && current.recorded_at.getTime() >= now.getTime()
        ? new Date(current.recorded_at.getTime() + 1)
        : now
    await sql.execute(
      `insert into "marketing_consent" ("id", "store_id", "subject_key", "purpose", "status", "source", "token_hash", "evidence_ref", "recorded_by", "recorded_at", "simulated")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateEntityId(undefined, "mcons"),
        store,
        subject,
        purpose,
        next.status,
        next.source,
        next.token_hash,
        evidence_ref,
        `${actor.type}:${actor.id}`,
        at,
        !real,
      ]
    )
    return { status: next.status, written: true }
  }

  /**
   * The current consent status per subject (absent = no record). Simulated
   * rows count only with `include_simulated` (mock mail); a live send passes
   * false and sees real rows only.
   */
  @InjectManager()
  async consentStatuses(
    store_id: string,
    subject_keys: string[],
    purpose: ConsentPurpose,
    include_simulated = false,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Map<string, ConsentStatus>> {
    const store = requireId(store_id, "store_id")
    const p = check(purposeSchema, purpose, "purpose")
    const keys = [
      ...new Set(
        subject_keys.map((k) => check(subjectKeySchema, k, "subject_key"))
      ),
    ]
    const out = new Map<string, ConsentStatus>()
    const sql = sharedContext.manager as unknown as Sql
    for (let i = 0; i < keys.length; i += LIST_CHUNK) {
      const chunk = keys.slice(i, i + LIST_CHUNK)
      const rows = await sql.execute(
        `select distinct on ("subject_key") "subject_key", ${TRUSTED_STATUS} as "status" from "marketing_consent"
         where "store_id" = ? and "purpose" = ? and "deleted_at" is null ${include_simulated === true ? "" : `and "simulated" = false`}
         and "subject_key" in (${chunk.map(() => "?").join(", ")})
         order by "subject_key", "recorded_at" desc, "id" desc`,
        [store, p, ...chunk]
      )
      for (const r of rows) out.set(r.subject_key, r.status)
    }
    return out
  }

  /**
   * Every consent record of the given subjects (privacy export). Consent
   * records are append-only proof of consent and hold no address, only the
   * store-scoped subject key, so they are listed, not erased.
   */
  @InjectManager()
  async consentHistory(
    store_id: string,
    subject_keys: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    Array<{
      purpose: string
      status: string
      source: string
      recorded_at: Date
      simulated: boolean
    }>
  > {
    const store = requireId(store_id, "store_id")
    const keys = [
      ...new Set(
        subject_keys.map((k) => check(subjectKeySchema, k, "subject_key"))
      ),
    ]
    if (!keys.length) return []
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "purpose", "status", "source", "recorded_at", "simulated" from "marketing_consent"
       where "store_id" = ? and "deleted_at" is null and "subject_key" in (?)
       order by "recorded_at" asc, "id" asc`,
      [store, keys]
    )
    return rows.map((r) => ({
      purpose: r.purpose,
      status: r.status,
      source: r.source,
      recorded_at: new Date(r.recorded_at),
      simulated: r.simulated === true,
    }))
  }

  /** Suppresses a subject (idempotent: the first reason stays, except that a hard bounce upgrades it). */
  @InjectTransactionManager()
  async suppress(
    store_id: string,
    subject_key: string,
    reason: SuppressionReason,
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ created: boolean }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    return this.suppress_(
      sql,
      requireId(store_id, "store_id"),
      check(subjectKeySchema, subject_key, "subject_key"),
      check(suppressionReason, reason, "reason"),
      check(actorSchema, actor, "actor")
    )
  }

  private async suppress_(
    sql: Sql,
    store: string,
    subject: string,
    reason: SuppressionReason,
    actor: Actor
  ) {
    const rows = await sql.execute(
      `insert into "marketing_suppression" ("id", "store_id", "subject_key", "reason", "recorded_by", "recorded_at")
       values (?, ?, ?, ?, ?, now())
       on conflict ("store_id", "subject_key") where "deleted_at" is null
       do update set "reason" = excluded."reason", "recorded_by" = excluded."recorded_by", "recorded_at" = excluded."recorded_at"
       where excluded."reason" = 'hard_bounce' and "marketing_suppression"."reason" <> 'hard_bounce'
       returning "id", (xmax = 0) as "inserted"`,
      [
        generateEntityId(undefined, "msup"),
        store,
        subject,
        reason,
        `${actor.type}:${actor.id}`,
      ]
    )
    // A hard bounce upgrades an older, weaker reason (M2, IR-W2-102): order
    // mail must stop for a dead address; other reasons keep the first one.
    return { created: rows.length > 0 && rows[0].inserted === true }
  }

  /** Unsubscribe: suppression and consent withdrawal in one transaction. */
  @InjectTransactionManager()
  async unsubscribe(
    store_id: string,
    subject_key: string,
    source: "unsubscribe_link" | "admin_withdrawal",
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ suppressed: boolean; status: ConsentStatus }> {
    const store = requireId(store_id, "store_id")
    const subject = check(subjectKeySchema, subject_key, "subject_key")
    const a = check(actorSchema, actor, "actor")
    if (source !== "unsubscribe_link" && source !== "admin_withdrawal") {
      throw invalid("source is invalid")
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const s = await this.suppress_(
      sql,
      store,
      subject,
      source === "unsubscribe_link" ? "unsubscribed" : "admin",
      a
    )
    const c = await this.consentStep_(
      sql,
      store,
      subject,
      "marketing_email",
      { kind: "withdraw", source },
      a,
      null,
      false
    )
    return { suppressed: s.created, status: c.status }
  }

  /** The subset of subjects that are suppressed in this store. */
  @InjectManager()
  async suppressedKeys(
    store_id: string,
    subject_keys: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Set<string>> {
    const store = requireId(store_id, "store_id")
    const keys = [
      ...new Set(
        subject_keys.map((k) => check(subjectKeySchema, k, "subject_key"))
      ),
    ]
    const out = new Set<string>()
    const sql = sharedContext.manager as unknown as Sql
    for (let i = 0; i < keys.length; i += LIST_CHUNK) {
      const chunk = keys.slice(i, i + LIST_CHUNK)
      const rows = await sql.execute(
        `select "subject_key" from "marketing_suppression" where "store_id" = ? and "deleted_at" is null
         and "subject_key" in (${chunk.map(() => "?").join(", ")})`,
        [store, ...chunk]
      )
      for (const r of rows) out.add(r.subject_key)
    }
    return out
  }

  /** True when this subject is suppressed for a hard bounce in this store. */
  @InjectManager()
  async isHardBounced(
    store_id: string,
    subject_key: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const store = requireId(store_id, "store_id")
    const subject = check(subjectKeySchema, subject_key, "subject_key")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select 1 from "marketing_suppression" where "store_id" = ? and "subject_key" = ?
       and "reason" = 'hard_bounce' and "deleted_at" is null limit 1`,
      [store, subject]
    )
    return rows.length > 0
  }

  // ----- provider conversions ----------------------------------------------------

  /** Stores a provider's totals for a range; the same key is stored once. */
  @InjectTransactionManager()
  async recordProviderAggregate(
    store_id: string,
    input: AggregateInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ created: boolean }> {
    const store = requireId(store_id, "store_id")
    const v = check(aggregateInput, input, "aggregate")
    const sql = sharedContext.transactionManager as unknown as Sql
    await this.ownCampaign(sql, store, v.campaign_id)
    const rows = await sql.execute(
      `insert into "marketing_provider_conversion" ("id", "store_id", "campaign_id", "channel", "record_type", "period_from", "period_to", "conversions", "value_minor", "currency", "kind", "source", "idempotency_key", "observed_at")
       values (?, ?, ?, ?, 'aggregate', ?, ?, ?, ?, ?, ?, 'provider_reported', ?, ?)
       on conflict ("store_id", "idempotency_key") where "deleted_at" is null do nothing returning "id"`,
      [
        generateEntityId(undefined, "mpcv"),
        store,
        v.campaign_id,
        v.channel,
        v.period_from,
        v.period_to,
        v.conversions,
        v.value_minor,
        v.currency,
        v.kind,
        v.idempotency_key,
        v.observed_at,
      ]
    )
    return { created: rows.length > 0 }
  }

  /** Stores a provider's claim of one order; one claim per campaign and order. */
  @InjectTransactionManager()
  async recordOrderClaim(
    store_id: string,
    input: ClaimInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ created: boolean }> {
    const store = requireId(store_id, "store_id")
    const v = check(claimInput, input, "claim")
    const sql = sharedContext.transactionManager as unknown as Sql
    await this.ownCampaign(sql, store, v.campaign_id)
    const rows = await sql.execute(
      `insert into "marketing_provider_conversion" ("id", "store_id", "campaign_id", "channel", "record_type", "order_id", "conversions", "value_minor", "currency", "kind", "source", "idempotency_key", "observed_at")
       values (?, ?, ?, ?, 'order_claim', ?, 1, ?, ?, ?, 'provider_reported', ?, ?)
       on conflict ("store_id", "idempotency_key") where "deleted_at" is null do nothing returning "id"`,
      [
        generateEntityId(undefined, "mpcv"),
        store,
        v.campaign_id,
        v.channel,
        v.order_id,
        v.value_minor,
        v.currency,
        v.kind,
        `claim:${v.campaign_id}:${v.order_id}`,
        v.observed_at,
      ]
    )
    return { created: rows.length > 0 }
  }

  @InjectManager()
  async providerConversions(
    store_id: string,
    filter: { campaign_ids?: string[] } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ConversionRow[]> {
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(store_id, "store_id")]
    if (filter.campaign_ids) {
      const ids = filter.campaign_ids.map((i) => requireId(i, "campaign_id"))
      if (!ids.length) return []
      where.push(`"campaign_id" in (${ids.map(() => "?").join(", ")})`)
      params.push(...ids)
    }
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_provider_conversion" where ${where.join(" and ")}
       order by "observed_at" asc, "id" asc limit 10000`,
      params
    )
    return rows.map(toConversion)
  }

  private async ownCampaign(sql: Sql, store: string, campaign_id: string) {
    const rows = await sql.execute(
      `select "id" from "marketing_campaign" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [campaign_id, store]
    )
    if (!rows[0]) throw notFound("campaign")
  }

  // ----- proposals ---------------------------------------------------------------

  @InjectTransactionManager()
  async addProposal(
    store_id: string,
    input: {
      plan_id: string
      campaign_id?: string | null
      type: "recommendation" | "experiment"
      body: Record<string, unknown>
    },
    actor: Actor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ProposalRow> {
    const store = requireId(store_id, "store_id")
    const a = check(actorSchema, actor, "actor")
    if (input.type !== "recommendation" && input.type !== "experiment") {
      throw invalid("type is invalid")
    }
    if (input.body?.status !== "proposal" || input.body?.executes !== false) {
      throw invalid("only proposals that do not execute can be stored")
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const plan = await sql.execute(
      `select "id" from "marketing_plan" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [requireId(input.plan_id, "plan_id"), store]
    )
    if (!plan[0]) throw notFound("plan")
    if (input.campaign_id)
      await this.ownCampaign(
        sql,
        store,
        requireId(input.campaign_id, "campaign_id")
      )
    const rows = await sql.execute(
      `insert into "marketing_proposal" ("id", "store_id", "plan_id", "campaign_id", "type", "body", "status", "created_by")
       values (?, ?, ?, ?, ?, ?::jsonb, 'proposal', ?) returning *`,
      [
        generateEntityId(undefined, "mprop"),
        store,
        input.plan_id,
        input.campaign_id ?? null,
        input.type,
        JSON.stringify(input.body),
        `${a.type}:${a.id}`,
      ]
    )
    return toProposal(rows[0])
  }

  @InjectManager()
  async listProposals(
    store_id: string,
    plan_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ProposalRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "marketing_proposal" where "store_id" = ? and "plan_id" = ? and "deleted_at" is null
       order by "created_at" asc, "id" asc limit 500`,
      [requireId(store_id, "store_id"), requireId(plan_id, "plan_id")]
    )
    return rows.map(toProposal)
  }
}

export default MarketingOpsModuleService
