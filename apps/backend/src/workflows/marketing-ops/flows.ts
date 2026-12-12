import { randomBytes } from "node:crypto"
import { sendNewsletterConfirm } from "../../modules/notifications/customer-container"
import { isChannelError } from "../../lib/marketing-channels/errors"
import {
  adminResolveReconciliation,
  attemptResultFor,
  canTransition,
  detectDrift,
  GOVERNANCE_BLOCK_EXCEPTION_KIND,
  planSubmission,
  reconcile,
  stateAfterSubmission,
  type CampaignState,
  type ReconciliationResult,
  type SubmissionAttempt,
  type SubmissionResult,
} from "../../lib/marketing-channels/states"
import type {
  CampaignSnapshot,
  MarketingChannelAdapter,
  SpendReport,
} from "../../lib/marketing-channels/types"
import {
  summariseAttribution,
  type AttributionSummary,
  type CampaignSpend,
} from "../../lib/marketing-ops/attribution"
import {
  addDays,
  budgetFindings,
  closeOpenVersions,
  dayOf,
  openVersion,
  reservationFor,
  settleVersion,
  type BudgetVersion,
} from "../../lib/marketing-ops/budget"
import { checkCreative, factsHash } from "../../lib/marketing-ops/claims"
import {
  ConsentRuleError,
  checkConsentSource,
  planAudience,
  consentHashKey,
  subjectKey,
  tokenHash,
} from "../../lib/marketing-ops/consent"
import {
  designExperiment,
  recommend,
  type ExperimentMetric,
  type Recommendation,
} from "../../lib/marketing-ops/optimise"
import { evaluatePlan } from "../../lib/marketing-ops/plan"
import type {
  CampaignChannel,
  PlanMarket,
  PlanObjective,
  SuppressionReason,
} from "../../lib/marketing-ops/types"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionKind,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import {
  resolveGovernance,
  type Authorization,
  type AuthorizeRequest,
} from "../../lib/ops/governance-port"
import {
  MARKETING_OPS_MODULE,
  MarketingOpsError,
} from "../../modules/marketing-ops"
import { pauseCheck } from "../../lib/ops/pause-guard"
import { mailOptionsFromEnv } from "../../modules/notifications/providers/email/options"
import { hashKeyMissing } from "../../modules/marketing-ops/errors"
import type MarketingOpsModuleService from "../../modules/marketing-ops/service"
import type { CampaignRow, PlanRow } from "../../modules/marketing-ops/service"
import type { Actor } from "../../modules/marketing-ops/rules"
import {
  defaultAdapterId,
  resolveAdapters,
  resolveClock,
  resolveMailer,
  resolveOrderFacts,
  resolveProductFacts,
  resolveValidationFacts,
} from "./sources"

/**
 * Marketing workflows (brief AG-013-02), run in the app container by the
 * admin routes and the sweep job: they resolve governance, exceptions, the
 * channel adapters and the facts sources, and pass results into the
 * marketing_ops module service.
 *
 * Governance (contract 6.1): every spending call (activation, budget change,
 * resume) calls `authorize` immediately before the adapter, acts only on
 * `allow`, passes the authorisation into the adapter (defence in depth), and
 * reports the outcome with `confirm`. Pausing is not governed: it reduces
 * spend and must work as an emergency stop.
 */

type Resolver = { resolve: (key: string) => unknown }
export type FlowCtx = {
  container: Resolver
  store_id: string
  actor: Actor
  now?: Date
}

export const CAMPAIGN_ACTION = "campaign.activate"
/** Governance action of the double opt-in confirmation mail (catalogue 6.6). */
export const CUSTOMER_MESSAGE_ACTION = "customer_message.send"
/** An in-flight claim older than this is treated as possibly sent (reconciled, never resent). */
export const STALE_IN_FLIGHT_MS = 10 * 60 * 1000
const RESOURCE = "marketing_campaign"

const ops = (c: Resolver) =>
  c.resolve(MARKETING_OPS_MODULE) as MarketingOpsModuleService
const today = (ctx: { now?: Date }) => dayOf(ctx.now ?? new Date())
const fail = (code: string, status: 400 | 403 | 404 | 409, message: string) =>
  new MarketingOpsError(code, status, message)

function exceptionPort(c: Resolver): ExceptionPort | null {
  try {
    const v = c.resolve(EXCEPTION_PORT_KEY) as Partial<ExceptionPort> | null
    return v && typeof v.open === "function" ? (v as ExceptionPort) : null
  } catch {
    return null
  }
}

async function openException(
  ctx: FlowCtx,
  campaign: CampaignRow,
  kind: ExceptionKind,
  reason_code: string,
  evidence: Record<string, unknown>
) {
  const port = exceptionPort(ctx.container)
  if (!port) return null
  return port.open({
    kind,
    severity: kind === "budget_overrun" ? "critical" : "high",
    store_id: campaign.store_id,
    subject_type: RESOURCE,
    subject_id: campaign.id,
    dedupe_key: `marketing:${kind}:${campaign.id}:${reason_code}`,
    reason_code,
    evidence: {
      campaign_id: campaign.id,
      channel: campaign.channel,
      kind: "simulation",
      ...evidence,
    },
    responsible_role: "marketing_admin",
    recommended_action:
      kind === "budget_overrun" ? "review_spend_and_budget" : "review_campaign",
    retry_eligible: false,
    approval_required: true,
  })
}

function adapterFor(
  ctx: FlowCtx,
  campaign: CampaignRow
): MarketingChannelAdapter {
  const a = resolveAdapters(ctx.container).get(campaign.adapter_id)
  if (!a) throw fail("adapter_unavailable", 409, "no adapter for this campaign")
  return a
}

function toResult(e: unknown): SubmissionResult {
  if (isChannelError(e)) {
    return {
      ok: false,
      code: e.code,
      outcome: e.outcome,
      retryable: e.retryable,
    }
  }
  // An unexpected error after the call left: treat as maybe sent.
  return {
    ok: false,
    code: "timeout_after_send",
    outcome: "maybe_sent",
    retryable: false,
  }
}

function governanceBlock(auth: Authorization): SubmissionResult {
  return {
    ok: false,
    code:
      auth.decision === "require_approval"
        ? "approval_required"
        : "governance_denied",
    outcome: "definitely_not_sent",
    retryable: false,
  }
}

function authorizeRequest(
  ctx: FlowCtx,
  campaign: CampaignRow,
  adapter: MarketingChannelAdapter,
  input: {
    key: string
    purpose: "activate" | "budget_change" | "resume"
    daily_minor: number
    from: string
    to: string
    approval_id?: string
    data_observed_at: string
  }
): AuthorizeRequest {
  return {
    actor: ctx.actor,
    action: CAMPAIGN_ACTION,
    store_id: campaign.store_id,
    market: campaign.market,
    resource: { type: RESOURCE, id: campaign.id },
    effect_mode: adapter.kind === "mock" ? "simulation" : "live",
    amount_minor: reservationFor(input.daily_minor, input.from, input.to),
    currency: campaign.currency,
    // Bound into the approval hash: a different budget or window needs a new approval.
    params: {
      purpose: input.purpose,
      campaign_id: campaign.id,
      channel: campaign.channel,
      daily_minor: input.daily_minor,
      currency: campaign.currency,
      from: input.from,
      to: input.to,
      version: campaign.version,
    },
    risk: "high",
    ...(input.approval_id ? { approval_id: input.approval_id } : {}),
    idempotency_key: input.key,
    data_observed_at: input.data_observed_at,
  }
}

/**
 * The time the economics behind a campaign were observed (contract 12,
 * `data_observed_at`): when the validation run of its plan finished, else
 * when the plan was created from it.
 */
async function observedAt(ctx: FlowCtx, c: CampaignRow): Promise<string> {
  const plan = await ops(ctx.container).getPlan(ctx.store_id, c.plan_id)
  const at = plan.economics?.data_observed_at
  if (typeof at === "string" && !Number.isNaN(Date.parse(at))) {
    return new Date(at).toISOString()
  }
  return plan.created_at.toISOString()
}

// ----- plans ----------------------------------------------------------------------------

export async function createPlanFlow(
  ctx: FlowCtx,
  input: {
    link_id: string
    market: PlanMarket
    variant_id?: string | null
    objective: PlanObjective
    channels: CampaignChannel[]
    target_cac_minor?: number | null
    idempotency_key: string
  }
): Promise<{ plan: PlanRow; created: boolean }> {
  const facts = await resolveValidationFacts(ctx.container).read(
    input.link_id,
    ctx.store_id
  )
  const result = evaluatePlan(facts, {
    store_id: ctx.store_id,
    market: input.market,
    variant_id: input.variant_id ?? null,
    target_cac_minor: input.target_cac_minor ?? null,
  })
  if (!result.eligible) {
    throw fail(
      "plan_not_eligible",
      409,
      `plan not eligible: ${result.reasons.join(", ")}`
    )
  }
  return ops(ctx.container).createPlan(
    ctx.store_id,
    {
      product_id: facts!.product_id,
      link_id: input.link_id,
      variant_id: result.economics.variant_id,
      market: input.market,
      objective: input.objective,
      channels: input.channels,
      economics: result.economics as unknown as Record<string, unknown>,
      validation_run_id: facts!.run_id,
      idempotency_key: input.idempotency_key,
    },
    ctx.actor
  )
}

// ----- creatives --------------------------------------------------------------------------

export async function createCreativeFlow(
  ctx: FlowCtx,
  input: {
    plan_id: string
    channel: CampaignChannel
    locale: "nl-NL" | "de-DE" | "en-GB"
    headline: string
    body: string
    claims: { key: string; value: string | number | boolean }[]
    origin: "human" | "ai_suggested"
  }
) {
  const plan = await ops(ctx.container).getPlan(ctx.store_id, input.plan_id)
  const facts =
    (await resolveProductFacts(ctx.container).read(plan.product_id)) ?? {}
  const result = checkCreative(input, facts)
  return ops(ctx.container).createCreative(
    ctx.store_id,
    {
      ...input,
      source_facts: facts,
      facts_hash: factsHash(facts),
      check: result as unknown as Record<string, unknown>,
    },
    ctx.actor
  )
}

// ----- campaign lifecycle before activation ------------------------------------------------------

/** Human steps of 8.1: submit for review, reviewed, approved (admin users), scheduled, cancelled. */
export async function stepCampaign(
  ctx: FlowCtx,
  campaign_id: string,
  step: "submit" | "review" | "approve" | "schedule" | "cancel"
): Promise<CampaignRow> {
  const svc = ops(ctx.container)
  const c = await svc.getCampaign(ctx.store_id, campaign_id)
  const map: Record<typeof step, [CampaignState[], CampaignState]> = {
    submit: [["draft"], "awaiting_review"],
    review: [["awaiting_review"], "awaiting_approval"],
    approve: [["awaiting_approval"], "approved"],
    schedule: [["approved"], "scheduled"],
    cancel: [
      [
        "draft",
        "awaiting_review",
        "awaiting_approval",
        "approved",
        "scheduled",
        "active",
        "paused",
      ],
      "cancelled",
    ],
  }
  const [from, to] = map[step]
  if (!from.includes(c.status)) {
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  }
  if ((step === "review" || step === "approve") && ctx.actor.type !== "admin") {
    throw fail("forbidden", 403, "this needs a signed-in admin user")
  }
  if (step === "review") {
    // Every creative must still be approved when the campaign is reviewed.
    const creatives = await svc.creativesOfPlan(ctx.store_id, c.plan_id)
    const ok = c.creative_ids.every((id) =>
      creatives.some((x) => x.id === id && x.status === "approved")
    )
    if (!ok)
      throw fail(
        "creative_not_approved",
        409,
        "a creative is no longer approved"
      )
  }
  if (step === "schedule" && c.end_day < today(ctx)) {
    throw fail("campaign_window_passed", 409, "the campaign window has ended")
  }
  if (
    step === "cancel" &&
    (c.status === "active" || c.status === "paused") &&
    c.external_campaign_ref
  ) {
    // Stop spend first; pausing is never governed.
    await adapterFor(ctx, c).pause({
      external_campaign_ref: c.external_campaign_ref,
    })
  }
  const patch =
    step === "review"
      ? { reviewed_by: ctx.actor.id }
      : step === "approve"
        ? { approved_by: ctx.actor.id, approved_at: ctx.now ?? new Date() }
        : step === "cancel"
          ? {
              budget_versions: closeOpenVersions(
                c.budget_versions,
                today(ctx),
                today(ctx)
              ),
            }
          : undefined
  return svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: c.status,
    to,
    patch,
    event: { type: `campaign.${step}`, actor: ctx.actor },
  })
}

// ----- e-mail audience ------------------------------------------------------------------------------

/** Stores the audience of an e-mail campaign after the consent and suppression check. */
export async function setAudienceFlow(
  ctx: FlowCtx,
  campaign_id: string,
  subject_keys: string[]
) {
  const svc = ops(ctx.container)
  const c = await svc.getCampaign(ctx.store_id, campaign_id)
  if (c.channel !== "email")
    throw fail("not_email", 409, "only e-mail campaigns have an audience")
  if (
    ![
      "draft",
      "awaiting_review",
      "awaiting_approval",
      "approved",
      "scheduled",
    ].includes(c.status)
  ) {
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  }
  const plan = await audiencePlan(ctx, subject_keys)
  return svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: c.status,
    patch: {
      audience: {
        requested: plan.requested,
        eligible_count: plan.eligible.length,
        excluded: plan.excluded,
        eligible: plan.eligible,
        checked_at: (ctx.now ?? new Date()).toISOString(),
      },
    },
    event: {
      type: "audience.checked",
      actor: ctx.actor,
      data: {
        requested: plan.requested,
        eligible_count: plan.eligible.length,
        excluded: plan.excluded,
      },
    },
  })
}

async function audiencePlan(ctx: FlowCtx, keys: string[]) {
  const svc = ops(ctx.container)
  // Simulated consent counts only while mail is mock (SEC-W2-02).
  const consents = await svc.consentStatuses(
    ctx.store_id,
    keys,
    "marketing_email",
    resolveMailer(ctx.container).kind === "mock"
  )
  const suppressed = await svc.suppressedKeys(ctx.store_id, keys)
  return planAudience(
    keys,
    (s) => (consents.has(s) ? { status: consents.get(s)! } : null),
    (s) => suppressed.has(s)
  )
}

// ----- activation ---------------------------------------------------------------------------------------

export type ActivationResult = {
  campaign: CampaignRow
  outcome:
    | "active"
    | "already_active"
    | "blocked"
    | "failed"
    | "retry"
    | "reconciliation_required"
  authorization?: Authorization
  mock_sends?: number
}

/**
 * Submits a scheduled campaign through governance to its adapter (8.1):
 * `scheduled → submission_pending → active | failed | reconciliation_required`,
 * back to `scheduled` when governance blocks. A campaign whose earlier
 * attempt may have reached the provider is never sent again.
 */
export async function activateFlow(
  ctx: FlowCtx,
  campaign_id: string,
  opts: { approval_id?: string } = {}
): Promise<ActivationResult> {
  const svc = ops(ctx.container)
  let c = await svc.getCampaign(ctx.store_id, campaign_id)
  if (c.status === "active") return { campaign: c, outcome: "already_active" }
  if (c.status !== "scheduled" && c.status !== "submission_pending") {
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  }
  const plan = planSubmission(c.provider_key, c.attempts)
  if (plan.action === "reconcile")
    throw fail("reconciliation_required", 409, "reconcile first")
  if (plan.action === "wait_in_flight") {
    // A claim older than the stale window may have reached the provider before
    // a crash: it is never resent, it is reconciled.
    const age =
      (ctx.now ?? new Date()).getTime() - c.status_changed_at.getTime()
    if (c.status === "submission_pending" && age > STALE_IN_FLIGHT_MS) {
      const attempts = c.attempts.map((a) =>
        a.result === "in_flight" ? { ...a, result: "uncertain" as const } : a
      )
      const moved = await svc.applyCampaign(ctx.store_id, c.id, {
        at: ctx.now,
        expect_status: "submission_pending",
        expect_governance_seq: c.governance_seq,
        to: "reconciliation_required",
        patch: { attempts },
        event: { type: "submission.stale", actor: ctx.actor },
      })
      return { campaign: moved, outcome: "reconciliation_required" }
    }
    throw fail("submission_in_flight", 409, "a submission is in flight")
  }
  if (plan.action === "already_accepted")
    return { campaign: c, outcome: "already_active" }
  if (plan.action === "stop")
    throw fail("submission_stopped", 409, `submission stopped: ${plan.reason}`)

  const from = c.start_day > today(ctx) ? c.start_day : today(ctx)
  if (from > c.end_day)
    throw fail("campaign_window_passed", 409, "the campaign window has ended")
  const adapter = adapterFor(ctx, c)

  // E-mail: consent and suppression are checked again right before the send.
  let recipients: string[] | null = null
  let audience: Record<string, unknown> | null = null
  if (c.channel === "email") {
    const stored = (c.audience?.eligible as string[] | undefined) ?? []
    const now = await audiencePlan(ctx, stored)
    if (!now.eligible.length)
      throw fail(
        "no_eligible_recipients",
        409,
        "no recipient has a confirmed consent"
      )
    recipients = now.eligible
    audience = {
      ...(c.audience ?? {}),
      final_eligible_count: now.eligible.length,
      final_excluded: now.excluded,
    }
  }

  const observed = await observedAt(ctx, c)
  // Claim the attempt before anything leaves (crash-safe: an in-flight attempt is never resent).
  const attempts: SubmissionAttempt[] = [
    ...c.attempts,
    {
      attempt: plan.attempt,
      idempotency_key: plan.idempotency_key,
      result: "in_flight",
    },
  ]
  c = await svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: c.status,
    expect_governance_seq: c.governance_seq,
    to: "submission_pending",
    patch: { attempts, governance_seq: plan.attempt },
    event: {
      type: "submission.claimed",
      actor: ctx.actor,
      data: { attempt: plan.attempt },
    },
  })

  const request = authorizeRequest(ctx, c, adapter, {
    key: plan.governance_key,
    purpose: "activate",
    daily_minor: c.daily_minor,
    from,
    to: c.end_day,
    approval_id: opts.approval_id,
    data_observed_at: observed,
  })
  const governance = resolveGovernance(ctx.container)
  const authorization = await governance.authorize(request)

  let result: SubmissionResult
  let ack: { external_campaign_ref: string } | null = null
  if (authorization.decision !== "allow") {
    result = governanceBlock(authorization)
  } else {
    try {
      ack = await adapter.createCampaign(
        {
          campaign_id: c.id,
          store_id: c.store_id,
          market: c.market,
          name: c.name,
          budget: { daily_minor: c.daily_minor, currency: c.currency },
          idempotency_key: c.provider_key,
        },
        { authorization, request }
      )
      result = { ok: true }
    } catch (e) {
      result = toResult(e)
    }
  }

  const settled = attempts.map((a) =>
    a.attempt === plan.attempt ? { ...a, result: attemptResultFor(result) } : a
  )
  const counts = {
    not_sent: settled.filter((a) => a.result === "not_sent").length,
    governance_blocks: settled.filter(
      (a) => a.result === "blocked_by_governance"
    ).length,
  }
  const next = stateAfterSubmission(result, counts)

  if (authorization.decision === "allow") {
    await governance.confirm(
      { idempotency_key: plan.governance_key },
      result.ok
        ? { status: "succeeded" } // committed: the provider reports spend later
        : result.outcome === "maybe_sent" ||
            result.outcome === "invalid_response"
          ? { status: "uncertain" }
          : { status: "failed" }
    )
  }

  const versions =
    result.ok || next === "reconciliation_required"
      ? openVersion(c.budget_versions, {
          governance_key: plan.governance_key,
          from,
          to: c.end_day,
          daily_minor: c.daily_minor,
          currency: c.currency,
          state: result.ok ? "committed" : "uncertain",
        })
      : c.budget_versions
  c = await svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: "submission_pending",
    to: next,
    patch: {
      attempts: settled,
      budget_versions: versions,
      ...(ack ? { external_campaign_ref: ack.external_campaign_ref } : {}),
      ...(authorization.decision === "require_approval"
        ? { approval_request_id: authorization.approval_request_id }
        : {}),
      ...(audience ? { audience } : {}),
    },
    event: {
      type: "submission.result",
      actor: ctx.actor,
      data: {
        decision: authorization.decision,
        policy_version: authorization.policy_version,
        reasons: "reasons" in authorization ? authorization.reasons : [],
        result: result.ok ? "accepted" : result.code,
        effect_mode: request.effect_mode,
      },
    },
  })

  if (
    !result.ok &&
    next === "failed" &&
    counts.governance_blocks > 0 &&
    GOVERNANCE_BLOCK_CODES_HIT(result)
  ) {
    await openException(
      ctx,
      c,
      GOVERNANCE_BLOCK_EXCEPTION_KIND,
      "governance_block_limit",
      {
        blocks: counts.governance_blocks,
      }
    )
  }

  let mock_sends: number | undefined
  if (result.ok && recipients) {
    const mailer = resolveMailer(ctx.container)
    for (const subject_key of recipients) {
      await mailer.send({
        store_id: c.store_id,
        subject_key,
        template: "campaign",
        campaign_id: c.id,
        kind: "mock",
      })
    }
    mock_sends = recipients.length
  }

  const outcome: ActivationResult["outcome"] =
    next === "active"
      ? "active"
      : next === "scheduled"
        ? "blocked"
        : next === "submission_pending"
          ? "retry"
          : next === "reconciliation_required"
            ? "reconciliation_required"
            : "failed"
  return { campaign: c, outcome, authorization, mock_sends }
}

function GOVERNANCE_BLOCK_CODES_HIT(r: SubmissionResult): boolean {
  return (
    !r.ok && (r.code === "governance_denied" || r.code === "approval_required")
  )
}

// ----- reconciliation ------------------------------------------------------------------------------------

export async function reconcileFlow(ctx: FlowCtx, campaign_id: string) {
  const svc = ops(ctx.container)
  const c = await svc.getCampaign(ctx.store_id, campaign_id)
  if (c.status !== "reconciliation_required") {
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  }
  const registry = resolveAdapters(ctx.container)
  const adapter = adapterFor(ctx, c)
  let lookup: CampaignSnapshot | null | "lookup_failed"
  try {
    lookup = await adapter.findCampaign({ idempotency_key: c.provider_key })
  } catch {
    lookup = "lookup_failed"
  }
  const r = reconcile(lookup, registry.keyLookupGuaranteed(c.adapter_id))
  return applyReconciliation(ctx, c, r, null)
}

async function applyReconciliation(
  ctx: FlowCtx,
  c: CampaignRow,
  r:
    | ReconciliationResult
    | {
        state: "active" | "failed"
        external_campaign_ref: string | null
        evidence_ref: string
      },
  admin: string | null
) {
  const svc = ops(ctx.container)
  const attempts = c.attempts.map((a) =>
    a.result === "uncertain"
      ? {
          ...a,
          result: (r.state === "active"
            ? "accepted"
            : r.state === "failed"
              ? "not_sent"
              : "uncertain") as SubmissionAttempt["result"],
        }
      : a
  )
  if (r.state === "reconciliation_required") {
    return svc.applyCampaign(ctx.store_id, c.id, {
      at: ctx.now,
      expect_status: c.status,
      patch: { last_reconcile: r as unknown as Record<string, unknown> },
      event: {
        type: "reconcile.undecided",
        actor: ctx.actor,
        data: { reason: r.reason },
      },
    })
  }
  // The uncertain reservation stays uncertain in governance until an admin
  // resolves it there (contract 6.1); the version records what we know.
  const versions: BudgetVersion[] =
    r.state === "failed"
      ? c.budget_versions.map((v) =>
          v.state === "uncertain" ? { ...v, to: addDays(v.from, -1) } : v
        )
      : c.budget_versions
  return svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: c.status,
    to: r.state,
    patch: {
      attempts,
      budget_versions: versions,
      last_reconcile: r as unknown as Record<string, unknown>,
      ...("external_campaign_ref" in r && r.external_campaign_ref
        ? { external_campaign_ref: r.external_campaign_ref }
        : {}),
    },
    event: {
      type: admin ? "reconcile.admin" : "reconcile.auto",
      actor: ctx.actor,
      data: {
        state: r.state,
        ...("evidence_ref" in r ? { evidence_ref: r.evidence_ref } : {}),
      },
    },
  })
}

export async function adminReconcileFlow(
  ctx: FlowCtx,
  campaign_id: string,
  input: {
    state: "active" | "failed"
    evidence_ref: string
    external_campaign_ref?: string
  }
) {
  const c = await ops(ctx.container).getCampaign(ctx.store_id, campaign_id)
  let r
  try {
    r = adminResolveReconciliation({
      current_state: c.status,
      last_reconcile: (c.last_reconcile as unknown as ReconciliationResult) ?? {
        state: "active",
        external_campaign_ref: "",
      },
      actor: ctx.actor,
      state: input.state,
      evidence_ref: input.evidence_ref,
      external_campaign_ref: input.external_campaign_ref,
    })
  } catch {
    throw fail(
      "reconciliation_not_undecided",
      409,
      "automatic reconciliation has not been tried or has decided"
    )
  }
  if (!r.ok) throw fail(r.code, r.code === "admin_required" ? 403 : 400, r.code)
  return applyReconciliation(ctx, c, r, r.decided_by)
}

// ----- pause, resume, budget change, completion --------------------------------------------------------

/** Not governed: pausing stops spend (emergency stop). Closes the open budget version today. */
export async function pauseFlow(
  ctx: FlowCtx,
  campaign_id: string,
  reason = "admin"
) {
  const svc = ops(ctx.container)
  const c = await svc.getCampaign(ctx.store_id, campaign_id)
  if (c.status !== "active")
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  await adapterFor(ctx, c).pause({
    external_campaign_ref: c.external_campaign_ref!,
  })
  return svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: "active",
    to: "paused",
    patch: {
      budget_versions: closeOpenVersions(
        c.budget_versions,
        today(ctx),
        today(ctx)
      ),
    },
    event: { type: "campaign.pause", actor: ctx.actor, data: { reason } },
  })
}

async function governedCall(
  ctx: FlowCtx,
  c: CampaignRow,
  purpose: "budget_change" | "resume",
  daily_minor: number,
  approval_id: string | undefined,
  call: (
    adapter: MarketingChannelAdapter,
    gov: { authorization: Authorization; request: AuthorizeRequest }
  ) => Promise<unknown>,
  onSuccess: (versions: BudgetVersion[]) => {
    to?: CampaignState
    patch: Record<string, unknown>
  }
) {
  const svc = ops(ctx.container)
  const from = today(ctx)
  if (from > c.end_day)
    throw fail("campaign_window_passed", 409, "the campaign window has ended")
  const adapter = adapterFor(ctx, c)
  const observed = await observedAt(ctx, c)
  const seq = c.governance_seq + 1
  const key = `${c.provider_key}:attempt:${seq}`
  // Reserve the key number first, so two concurrent calls cannot share it.
  const claimed = await svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: c.status,
    expect_governance_seq: c.governance_seq,
    patch: { governance_seq: seq },
    event: {
      type: `${purpose}.claimed`,
      actor: ctx.actor,
      data: { daily_minor, governance_seq: seq },
    },
  })
  const request = authorizeRequest(ctx, claimed, adapter, {
    key,
    purpose,
    daily_minor,
    from,
    to: c.end_day,
    approval_id,
    data_observed_at: observed,
  })
  const governance = resolveGovernance(ctx.container)
  const authorization = await governance.authorize(request)
  if (authorization.decision !== "allow") {
    await svc.recordCampaignEvent(ctx.store_id, c.id, {
      type: `${purpose}.blocked`,
      actor: ctx.actor,
      data: {
        decision: authorization.decision,
        reasons: "reasons" in authorization ? authorization.reasons : [],
        ...(authorization.decision === "require_approval"
          ? { approval_request_id: authorization.approval_request_id }
          : {}),
      },
    })
    const code =
      authorization.decision === "require_approval"
        ? "approval_required"
        : "governance_denied"
    const err = fail(code, 403, `governance answered ${authorization.decision}`)
    ;(
      err as MarketingOpsError & { authorization?: Authorization }
    ).authorization = authorization
    throw err
  }
  let result: SubmissionResult
  try {
    await call(adapter, { authorization, request })
    result = { ok: true }
  } catch (e) {
    result = toResult(e)
  }
  await governance.confirm(
    { idempotency_key: key },
    result.ok
      ? { status: "succeeded" }
      : result.outcome === "maybe_sent" || result.outcome === "invalid_response"
        ? { status: "uncertain" }
        : { status: "failed" }
  )
  if (!result.ok) {
    await svc.recordCampaignEvent(ctx.store_id, c.id, {
      type: `${purpose}.failed`,
      actor: ctx.actor,
      data: { code: result.code, outcome: result.outcome },
    })
    throw fail(
      result.outcome === "maybe_sent" || result.outcome === "invalid_response"
        ? "provider_uncertain"
        : "provider_failed",
      409,
      `the provider call did not succeed (${result.code})`
    )
  }
  const versions = openVersion(claimed.budget_versions, {
    governance_key: key,
    from,
    to: c.end_day,
    daily_minor,
    currency: c.currency,
  })
  const s = onSuccess(versions)
  return svc.applyCampaign(ctx.store_id, c.id, {
    at: ctx.now,
    expect_status: claimed.status,
    to: s.to,
    patch: { budget_versions: versions, ...s.patch },
    event: {
      type: `${purpose}.done`,
      actor: ctx.actor,
      data: { daily_minor, governance_key: key },
    },
  })
}

export async function updateBudgetFlow(
  ctx: FlowCtx,
  campaign_id: string,
  input: { daily_minor: number; approval_id?: string }
) {
  const c = await ops(ctx.container).getCampaign(ctx.store_id, campaign_id)
  if (c.status !== "active")
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  if (!c.external_campaign_ref)
    throw fail("invalid_transition", 409, "campaign has no provider reference")
  return governedCall(
    ctx,
    c,
    "budget_change",
    input.daily_minor,
    input.approval_id,
    (adapter, gov) =>
      adapter.updateBudget(
        {
          external_campaign_ref: c.external_campaign_ref!,
          campaign_id: c.id,
          idempotency_key: c.provider_key,
        },
        { daily_minor: input.daily_minor, currency: c.currency },
        gov
      ),
    () => ({ patch: { daily_minor: input.daily_minor } })
  )
}

export async function resumeFlow(
  ctx: FlowCtx,
  campaign_id: string,
  input: { approval_id?: string } = {}
) {
  const c = await ops(ctx.container).getCampaign(ctx.store_id, campaign_id)
  if (c.status !== "paused")
    throw fail("invalid_transition", 409, `campaign is ${c.status}`)
  return governedCall(
    ctx,
    c,
    "resume",
    c.daily_minor,
    input.approval_id,
    (adapter, gov) =>
      adapter.resume(
        {
          external_campaign_ref: c.external_campaign_ref!,
          campaign_id: c.id,
          idempotency_key: c.provider_key,
        },
        gov
      ),
    () => ({ to: "active", patch: {} })
  )
}

// ----- sync: drift, delayed spend, provider conversions -------------------------------------------------

export type SyncReport = {
  campaign_id: string
  status: CampaignState
  findings: string[]
  confirmed_versions: number[]
  conversion_days: number
  exceptions: number
}

/**
 * One sync of a campaign that may spend: provider status drift
 * (`detectDrift`), budget and spend drift (`detectBudgetDrift` per day),
 * settlement of budget versions whose spend is final (governance `confirm`
 * with the actual amount), completion after the end day, and provider
 * conversions per final day. Critical drift pauses the campaign at the
 * provider and opens an exception.
 */
export async function syncCampaignFlow(
  ctx: FlowCtx,
  campaign_id: string
): Promise<SyncReport> {
  const svc = ops(ctx.container)
  let c = await svc.getCampaign(ctx.store_id, campaign_id)
  const report: SyncReport = {
    campaign_id: c.id,
    status: c.status,
    findings: [],
    confirmed_versions: [],
    conversion_days: 0,
    exceptions: 0,
  }
  if (
    !["active", "paused", "completed", "cancelled"].includes(c.status) ||
    !c.external_campaign_ref
  ) {
    return report
  }
  const adapter = adapterFor(ctx, c)
  const ref = { external_campaign_ref: c.external_campaign_ref }
  const day = today(ctx)

  // 1. Status drift.
  let snapshot: CampaignSnapshot | null = null
  try {
    snapshot = await adapter.getStatus(ref)
  } catch {
    await svc.recordCampaignEvent(ctx.store_id, c.id, {
      type: "sync.status_failed",
      actor: ctx.actor,
    })
  }
  const stopSpend = async (code: string, kind: ExceptionKind) => {
    if (snapshot?.status === "active") {
      try {
        snapshot = await adapter.pause(ref)
      } catch {
        // The exception below still asks a human to stop it.
      }
    }
    if (c.status === "active") {
      c = await svc.applyCampaign(ctx.store_id, c.id, {
        at: ctx.now,
        expect_status: "active",
        to: "paused",
        patch: {
          budget_versions: closeOpenVersions(c.budget_versions, day, day),
        },
        event: { type: "drift.paused", actor: ctx.actor, data: { code } },
      })
    }
    const e = await openException(ctx, c, kind, code, { day })
    if (e?.created) report.exceptions += 1
  }
  if (snapshot) {
    const drift = detectDrift(c.status, snapshot.status)
    if (drift) {
      report.findings.push(drift.code)
      await svc.recordCampaignEvent(ctx.store_id, c.id, {
        type: "drift.status",
        actor: ctx.actor,
        data: {
          code: drift.code,
          severity: drift.severity,
          provider_status: snapshot.status,
        },
      })
      if (drift.severity === "critical") {
        await stopSpend(
          drift.code,
          drift.code === "provider_rejected_by_policy"
            ? "reconciliation_discrepancy"
            : "budget_overrun"
        )
      } else if (
        drift.suggested_state &&
        canTransition(c.status, drift.suggested_state)
      ) {
        c = await svc.applyCampaign(ctx.store_id, c.id, {
          at: ctx.now,
          expect_status: c.status,
          to: drift.suggested_state,
          patch: {
            budget_versions: closeOpenVersions(c.budget_versions, day, day),
          },
          event: {
            type: "drift.followed",
            actor: ctx.actor,
            data: { code: drift.code },
          },
        })
      }
    }
  }

  // 2. Budget and spend drift (channels with spend only).
  if (adapter.capabilities.get_spend) {
    const to = c.end_day < day ? c.end_day : day
    let days: {
      day: string
      amount_minor: number
      currency: string
      label: "actual" | "pending"
    }[] = []
    try {
      days = (await adapter.getSpend(ref, { from: c.start_day, to })).days
    } catch {
      await svc.recordCampaignEvent(ctx.store_id, c.id, {
        type: "sync.spend_failed",
        actor: ctx.actor,
      })
    }
    const findings = budgetFindings(
      c.budget_versions,
      c.status === "active" ? snapshot : null,
      days,
      day
    )
    for (const f of findings) {
      report.findings.push(f.code)
      await svc.recordCampaignEvent(ctx.store_id, c.id, {
        type: "drift.budget",
        actor: ctx.actor,
        data: { code: f.code, severity: f.severity },
      })
      await stopSpend(f.code, f.exception_kind ?? "budget_overrun")
    }
  }

  // 3. Completion after the end day.
  if (c.status === "active" && c.end_day < day) {
    try {
      await adapter.pause(ref)
    } catch {
      // Completion is recorded anyway; the next sync flags spend after the end.
    }
    c = await svc.applyCampaign(ctx.store_id, c.id, {
      at: ctx.now,
      expect_status: "active",
      to: "completed",
      patch: {
        budget_versions: closeOpenVersions(c.budget_versions, c.end_day, day),
      },
      event: { type: "campaign.completed", actor: ctx.actor },
    })
  }

  // 4. Settle budget versions whose spend is final (delayed spend).
  const governance = resolveGovernance(ctx.container)
  let versions = c.budget_versions
  for (const v of versions) {
    if (v.state !== "committed") continue
    let spend: SpendReport | null = null
    if (adapter.capabilities.get_spend && v.to >= v.from) {
      try {
        spend = await adapter.getSpend(ref, { from: v.from, to: v.to })
      } catch {
        spend = null
      }
    }
    const decision = adapter.capabilities.get_spend
      ? settleVersion(v, spend, day)
      : v.to < day
        ? ({ action: "confirm", amount_minor: 0 } as const) // e-mail: no media spend
        : ({ action: "wait", reason: "range_open" } as const)
    if (decision.action !== "confirm") continue
    await governance.confirm(
      { idempotency_key: v.governance_key },
      { status: "succeeded", amount_minor: decision.amount_minor }
    )
    versions = versions.map((x) =>
      x.n === v.n
        ? {
            ...x,
            state: "confirmed" as const,
            confirmed_minor: decision.amount_minor,
          }
        : x
    )
    report.confirmed_versions.push(v.n)
    if (decision.amount_minor > v.reserved_minor) {
      const e = await openException(
        ctx,
        c,
        "budget_overrun",
        `version_${v.n}_over_reservation`,
        {
          reserved_minor: v.reserved_minor,
          spent_minor: decision.amount_minor,
          currency: v.currency,
        }
      )
      if (e?.created) report.exceptions += 1
    }
  }
  if (report.confirmed_versions.length) {
    c = await svc.applyCampaign(ctx.store_id, c.id, {
      at: ctx.now,
      expect_status: c.status,
      patch: { budget_versions: versions },
      event: {
        type: "spend.confirmed",
        actor: ctx.actor,
        data: { versions: report.confirmed_versions },
      },
    })
  }

  // 5. Provider conversions per final day (two days old, GUESS for reporting delay).
  if (adapter.capabilities.get_conversions) {
    const last = addDays(day, -2)
    const end = c.end_day < last ? c.end_day : last
    const known = new Set(
      (await svc.providerConversions(ctx.store_id, { campaign_ids: [c.id] }))
        .filter((r) => r.record_type === "aggregate")
        .map((r) => r.period_from)
    )
    for (let d = c.start_day; d <= end; d = addDays(d, 1)) {
      if (known.has(d)) continue
      try {
        const r = await adapter.getConversions(ref, { from: d, to: d })
        const saved = await svc.recordProviderAggregate(ctx.store_id, {
          campaign_id: c.id,
          channel: c.channel,
          period_from: d,
          period_to: d,
          conversions: r.conversions,
          value_minor: r.value_minor,
          currency: r.currency,
          kind: r.kind,
          idempotency_key: `agg:${c.id}:${d}`,
          observed_at: ctx.now ?? new Date(),
        })
        if (saved.created) report.conversion_days += 1
      } catch {
        break
      }
    }
  }
  report.status = c.status
  return report
}

// ----- attribution, recommendations, experiments ------------------------------------------------------

export function spendOf(c: CampaignRow): CampaignSpend {
  const versions = c.budget_versions.filter((v) => v.state !== "released")
  return {
    campaign_id: c.id,
    amount_minor: versions.reduce((n, v) => n + (v.confirmed_minor ?? 0), 0),
    currency: c.currency,
    complete:
      versions.length > 0 && versions.every((v) => v.state === "confirmed"),
    kind: "mock",
  }
}

export async function attributionFlow(
  ctx: FlowCtx,
  filter: { plan_id?: string; campaign_ids?: string[] }
): Promise<AttributionSummary> {
  const svc = ops(ctx.container)
  const { campaigns } = await svc.findCampaigns(
    ctx.store_id,
    { plan_id: filter.plan_id },
    { limit: 100 }
  )
  const chosen = filter.campaign_ids
    ? campaigns.filter((c) => filter.campaign_ids!.includes(c.id))
    : campaigns
  const currency = chosen[0]?.currency ?? "eur"
  const rows = await svc.providerConversions(ctx.store_id, {
    campaign_ids: chosen.map((c) => c.id),
  })
  const claims = rows.filter(
    (r) => r.record_type === "order_claim" && r.order_id
  )
  const orders = await resolveOrderFacts(ctx.container).read(
    claims.map((r) => r.order_id!)
  )
  return summariseAttribution({
    store_id: ctx.store_id,
    currency,
    campaign_ids: chosen.map((c) => c.id),
    aggregates: rows
      .filter((r) => r.record_type === "aggregate")
      .map((r) => ({
        campaign_id: r.campaign_id,
        conversions: r.conversions,
        value_minor: r.value_minor,
        currency: r.currency,
        kind: r.kind,
      })),
    claims: claims.map((r) => ({
      campaign_id: r.campaign_id,
      order_id: r.order_id!,
    })),
    orders,
    spend: chosen.map(spendOf),
  })
}

export async function recommendationsFlow(
  ctx: FlowCtx,
  plan_id: string,
  store: boolean
) {
  const svc = ops(ctx.container)
  const plan = await svc.getPlan(ctx.store_id, plan_id)
  const summary = await attributionFlow(ctx, { plan_id })
  const { campaigns } = await svc.findCampaigns(
    ctx.store_id,
    { plan_id },
    { limit: 100 }
  )
  const out: Recommendation[] = summary.campaigns.map((a) => {
    const c = campaigns.find((x) => x.id === a.campaign_id)!
    const spend = spendOf(c)
    return recommend({
      campaign_id: a.campaign_id,
      break_even_cac_minor: Number(plan.economics.break_even_cac_minor),
      break_even_roas_bp:
        plan.economics.break_even_roas_bp === null
          ? null
          : Number(plan.economics.break_even_roas_bp),
      verified_orders: a.verified.orders,
      verified_net_sales_minor: a.verified.net_sales_minor,
      provider_conversions: a.provider_reported.conversions,
      spend_minor: spend.complete ? spend.amount_minor : null,
      spend_final: spend.complete,
    })
  })
  if (store) {
    for (const r of out) {
      await svc.addProposal(
        ctx.store_id,
        {
          plan_id,
          campaign_id: r.campaign_id,
          type: "recommendation",
          body: r as unknown as Record<string, unknown>,
        },
        ctx.actor
      )
    }
  }
  return {
    recommendations: out,
    notice: summary.notice,
    causal: false as const,
  }
}

export async function experimentFlow(
  ctx: FlowCtx,
  plan_id: string,
  input: {
    hypothesis_code: string
    metric: ExperimentMetric
    arms: { creative_id: string; split_bp: number }[]
    max_days: number
    min_orders_per_arm?: number
  }
) {
  const svc = ops(ctx.container)
  const plan = await svc.getPlan(ctx.store_id, plan_id)
  const creatives = await svc.creativesOfPlan(ctx.store_id, plan_id)
  for (const a of input.arms) {
    if (
      !creatives.some((c) => c.id === a.creative_id && c.status === "approved")
    ) {
      throw fail(
        "creative_not_approved",
        409,
        "every arm needs an approved creative of this plan"
      )
    }
  }
  let design
  try {
    design = designExperiment({
      plan_id,
      ...input,
      break_even_cac_minor: Number(plan.economics.break_even_cac_minor),
    })
  } catch (e) {
    throw fail("invalid_experiment", 400, (e as Error).message)
  }
  return svc.addProposal(
    ctx.store_id,
    {
      plan_id,
      type: "experiment",
      body: design as unknown as Record<string, unknown>,
    },
    ctx.actor
  )
}

// ----- consent -----------------------------------------------------------------------------------------

const ruleError = (e: unknown) => {
  if (e instanceof ConsentRuleError) return fail(e.code, 400, e.message)
  return e
}

/** The subject-key secret; 503 hash_key_missing when it may not fall back (SEC-W2-04). */
function hashKey(): string {
  const key = consentHashKey()
  if (!key) throw hashKeyMissing()
  return key
}

/**
 * Whether double opt-in mail really goes out for this store (AG-013-20): the
 * project's live-send switch is on (MAIL_TRANSPORT=smtp, the same switch the
 * order notices use) and customer messages are not paused. Signup and confirm
 * both derive `simulated` from this, so a request and its confirm always agree.
 * A pause-check error fails closed (simulated).
 */
export async function consentMailIsLive(
  container: Resolver,
  store_id: string
): Promise<boolean> {
  if (mailOptionsFromEnv(process.env).transport !== "smtp") return false
  try {
    return !(await pauseCheck(container)({
      action: CUSTOMER_MESSAGE_ACTION,
      store_id,
    }))
  } catch {
    return false
  }
}

/**
 * Signup with double opt-in. The address is turned into the store's subject
 * key at once and never stored. The token travels only in the confirmation
 * mail (mock outbox), never back to the caller, and rows made under mock mail
 * are `simulated` (SEC-W2-02).
 */
export async function signupFlow(
  ctx: FlowCtx,
  input: { address: string; source: string; evidence_ref: string }
) {
  let key: string
  try {
    checkConsentSource(input.source)
    if (input.source !== "signup_form")
      throw new ConsentRuleError("invalid_source")
    key = subjectKey(ctx.store_id, input.address, hashKey())
  } catch (e) {
    throw ruleError(e)
  }
  // The confirmation mail is a customer message: a customer_messages (or
  // global, store, restricted-category) pause refuses the signup before
  // anything is written, so nothing waits on a mail that was never sent
  // (commerce-operations.md 6.5, AG-015-09). Fails closed.
  if (
    await pauseCheck(ctx.container)({
      action: CUSTOMER_MESSAGE_ACTION,
      store_id: ctx.store_id,
    })
  )
    throw fail(
      "paused",
      409,
      `${CUSTOMER_MESSAGE_ACTION} is paused by an active governance pause`
    )
  const token = randomBytes(24).toString("base64url")
  const svc = ops(ctx.container)
  const mailer = resolveMailer(ctx.container)
  const simulated = !(await consentMailIsLive(ctx.container, ctx.store_id))
  const step = await svc.consentStep(
    ctx.store_id,
    key,
    "marketing_email",
    { kind: "request", token_hash: tokenHash(token) },
    ctx.actor,
    input.evidence_ref,
    simulated
  )
  if (step.written) {
    await mailer.send({
      store_id: ctx.store_id,
      subject_key: key,
      template: "double_opt_in",
      confirmation_token: token,
      kind: "mock",
    })
    // Customer e-mail (AG-013-12): address and token only in memory, never stored.
    // A slow provider must not hang the public signup route.
    await Promise.race([
      sendNewsletterConfirm(ctx.container as never, {
        store_id: ctx.store_id,
        subject_key: key,
        token,
        address: input.address,
      }),
      new Promise((resolve) => setTimeout(resolve, 8000).unref?.()),
    ])
  }
  return {
    subject_key: key,
    status: step.status,
    simulated,
  }
}

/**
 * The person confirms their double opt-in through the link in the mail
 * (SEC-0915-21). Only the storefront confirmation route calls this; there is
 * no admin path, and the module refuses a confirm by any other actor.
 */
export async function confirmFlow(
  container: Resolver,
  store_id: string,
  input: { subject_key: string; token: string }
) {
  return ops(container).consentStep(
    store_id,
    input.subject_key,
    "marketing_email",
    { kind: "confirm", token: input.token },
    { type: "customer", id: "double_opt_in_link" },
    null,
    !(await consentMailIsLive(container, store_id))
  )
}

export async function unsubscribeFlow(
  ctx: FlowCtx,
  input: {
    subject_key?: string
    address?: string
    source: "unsubscribe_link" | "admin_withdrawal"
  }
) {
  let key = input.subject_key
  if (!key) {
    try {
      key = subjectKey(ctx.store_id, input.address ?? "", hashKey())
    } catch (e) {
      throw ruleError(e)
    }
  }
  return {
    subject_key: key,
    ...(await ops(ctx.container).unsubscribe(
      ctx.store_id,
      key,
      input.source,
      ctx.actor
    )),
  }
}

export async function suppressFlow(
  ctx: FlowCtx,
  input: { subject_key?: string; address?: string; reason: SuppressionReason }
) {
  let key = input.subject_key
  if (!key) {
    try {
      key = subjectKey(ctx.store_id, input.address ?? "", hashKey())
    } catch (e) {
      throw ruleError(e)
    }
  }
  return {
    subject_key: key,
    ...(await ops(ctx.container).suppress(
      ctx.store_id,
      key,
      input.reason,
      ctx.actor
    )),
  }
}

/** Provider postback simulation: a provider claims an order for a campaign (untrusted). */
export async function recordClaimFlow(
  ctx: FlowCtx,
  campaign_id: string,
  input: { order_id: string; value_minor: number }
) {
  const svc = ops(ctx.container)
  const c = await svc.getCampaign(ctx.store_id, campaign_id)
  const adapter = adapterFor(ctx, c)
  return svc.recordOrderClaim(ctx.store_id, {
    campaign_id: c.id,
    channel: c.channel,
    order_id: input.order_id,
    value_minor: input.value_minor,
    currency: c.currency,
    kind: adapter.kind,
    observed_at: ctx.now ?? new Date(),
  })
}

/** Campaigns one sweep run may sync at most (SEC-0915-22); env MARKETING_SWEEP_MAX. */
export function sweepMax(): number {
  const n = Number(process.env.MARKETING_SWEEP_MAX ?? "")
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100_000) : 5000
}

export type SweepResult = {
  reports: SyncReport[]
  scanned: number
  failed: number
  capped: boolean
}

/**
 * Where the next capped run resumes (SEC-0915-22, L-2). In process: a restart
 * falls back to the oldest campaign, which only costs fairness, never
 * correctness.
 */
let resumeCursor: string | null = null

/** Test hook: forget the saved resume point. */
export function resetSweepCursor(): void {
  resumeCursor = null
}

/**
 * Sweep for the job (SEC-0915-22): pages through every campaign that still
 * needs work (active, or holding a committed budget version), across all
 * stores, oldest first, until none is left or the run cap is reached.
 * `capped` says the cap cut the run short. The cursor of a capped run is
 * kept, and the next run resumes there and wraps around to the oldest, so
 * the newest campaigns are not starved. A run that finishes clears it.
 */
export async function sweepCampaigns(
  container: Resolver,
  now = resolveClock(container).now(),
  opts: { page_size?: number; max?: number } = {}
): Promise<SweepResult> {
  const svc = ops(container)
  const max = opts.max ?? sweepMax()
  const out: SweepResult = { reports: [], scanned: 0, failed: 0, capped: false }
  const seen = new Set<string>()
  // Pass 1 starts at the saved cursor; pass 2 (only when pass 1 reached the
  // end with budget left) wraps to the oldest and stops at the first
  // campaign pass 1 already synced.
  let wrapping = false
  let cursor: string | null = resumeCursor
  let wrapNeeded = cursor !== null
  let pass: "resume" | "wrap" = "resume"
  for (;;) {
    const pageSize = Math.min(opts.page_size ?? 100, max - out.scanned)
    const page: { campaigns: CampaignRow[]; next: string | null } =
      await svc.sweepPage(cursor, pageSize)
    let hitSeen = false
    for (const c of page.campaigns) {
      if (wrapping && seen.has(c.id)) {
        hitSeen = true
        break
      }
      seen.add(c.id)
      out.scanned++
      try {
        out.reports.push(
          await syncCampaignFlow(
            {
              container,
              store_id: c.store_id,
              actor: { type: "system", id: "marketing-ops-sync" },
              now,
            },
            c.id
          )
        )
      } catch {
        // One campaign's failure does not stop the sweep; the next run retries.
        out.failed++
      }
    }
    if (hitSeen) {
      resumeCursor = null
      break
    }
    cursor = page.next
    if (cursor !== null && out.scanned >= max) {
      out.capped = true
      resumeCursor = cursor
      break
    }
    if (cursor === null) {
      if (pass === "resume" && wrapNeeded) {
        pass = "wrap"
        wrapping = true
        wrapNeeded = false
        if (out.scanned >= max) {
          // Budget used exactly at the end of pass 1: resume from the oldest.
          out.capped = true
          resumeCursor = null
          break
        }
        continue
      }
      resumeCursor = null
      break
    }
  }
  return out
}

export { defaultAdapterId }
