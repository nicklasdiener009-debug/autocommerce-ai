import { z } from "@medusajs/framework/zod"
import {
  ACTION_CATEGORIES,
  BUDGET_CATEGORIES,
  hasOutsideEffect,
  lookupAction,
} from "../../lib/governance/catalogue"
import { canonicalJson } from "../../lib/governance/canonical"
import { GovernanceError } from "../../lib/governance/errors"
import {
  ACTOR_ID,
  PAUSE_SCOPES,
  type PauseScopeKind,
} from "../../lib/governance/policy"
import type { GovernanceActor } from "../../lib/ops/governance-port"

/**
 * Pure input checks and state rules of the governance module. The service
 * calls these before any write; routes validate their own bodies too.
 */

export const ID = ACTOR_ID
export const CODE = /^[a-z][a-z0-9_]{0,63}$/
/**
 * Decision reference in the decisions register's format (D-NNN,
 * docs/org/registers/decisions.md). Review SEC-0915-09: this is a FORMAT
 * check only. The service does not verify that the decision exists in the
 * register or that the owner made it; admins are trusted to cite a real one,
 * and the reference is stored for audit.
 */
export const DECISION_REF = /^D-[0-9]{3}$/
export const CURRENCY = /^[a-z]{3}$/
export const MARKET = /^[a-z]{2}(-[a-z]{2})?$/

export const APPROVAL_DEFAULT_TTL_S = 24 * 3600
export const APPROVAL_MAX_TTL_S = 7 * 24 * 3600

const bad = (code: string, message: string) =>
  new GovernanceError(code, 400, message)

export const forbidden = (message = "this needs a signed-in admin user") =>
  new GovernanceError("forbidden", 403, message)

export function requireActor(actor: unknown): GovernanceActor {
  const a = actor as GovernanceActor | null
  if (
    !a ||
    !["admin", "system", "agent"].includes(a.type) ||
    typeof a.id !== "string" ||
    !ID.test(a.id)
  ) {
    throw bad("invalid_actor", "actor must be {type: admin|system|agent, id}")
  }
  return { type: a.type, id: a.id }
}

/** Human decisions (decide, set autonomy, set budget, lift pause): admin only. */
export function requireAdmin(actor: unknown): GovernanceActor {
  const a = requireActor(actor)
  if (a.type !== "admin") throw forbidden()
  return a
}

export const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const id = z.string().regex(ID)
const nullableId = id.nullable().optional()

export const approvalRequestInput = z.strictObject({
  action: z.string().max(128),
  effect_mode: z.enum(["live", "simulation"]),
  store_id: nullableId,
  resource: z.strictObject({ type: id, id }),
  amount_minor: minor.nullable().optional(),
  currency: z.string().regex(CURRENCY).nullable().optional(),
  params: z.record(z.string(), z.unknown()),
  reason_code: z.string().regex(CODE),
  evidence: z.record(z.string(), z.unknown()).default({}),
  expires_in_s: z
    .number()
    .int()
    .min(60)
    .max(APPROVAL_MAX_TTL_S)
    .default(APPROVAL_DEFAULT_TTL_S),
})
export type ApprovalRequestInput = z.input<typeof approvalRequestInput>

export const DECIDE_REASONS = {
  approved: ["evidence_reviewed", "within_policy"],
  rejected: [
    "evidence_reviewed",
    "outside_policy",
    "insufficient_evidence",
    "risk_too_high",
  ],
  revision_requested: [
    "insufficient_evidence",
    "parameters_wrong",
    "requires_follow_up",
  ],
} as const

export const decideInput = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("approved"),
    reason_code: z.enum(DECIDE_REASONS.approved),
  }),
  z.strictObject({
    decision: z.literal("rejected"),
    reason_code: z.enum(DECIDE_REASONS.rejected),
  }),
  z.strictObject({
    decision: z.literal("revision_requested"),
    reason_code: z.enum(DECIDE_REASONS.revision_requested),
  }),
])
export type DecideInput = z.infer<typeof decideInput>

export const budgetLimitInput = z
  .strictObject({
    category: z.enum(BUDGET_CATEGORIES),
    mode: z.enum(["real", "simulation"]).default("real"),
    store_id: nullableId,
    period: z.enum(["day", "month", "total"]),
    period_start: z.iso.datetime(),
    currency: z.string().regex(CURRENCY),
    limit_minor: minor,
    decision_ref: z.string().regex(DECISION_REF).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    // D-014: the AI budget is 0; raising it is an owner decision.
    if (
      v.category === "ai" &&
      v.mode !== "simulation" &&
      v.limit_minor > 0 &&
      !v.decision_ref
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["decision_ref"],
        message: "an ai limit above 0 needs an owner decision_ref",
      })
    }
  })
export type BudgetLimitInput = z.input<typeof budgetLimitInput>

export const autonomyInput = z
  .strictObject({
    action: z.string().max(128),
    agent_id: nullableId,
    store_id: nullableId,
    market: z.string().regex(MARKET).nullable().optional(),
    supplier_id: nullableId,
    risk: z.enum(["low", "medium", "high"]).nullable().optional(),
    level: z.number().int().min(0).max(5),
    max_amount_minor: minor.nullable().optional(),
    currency: z.string().regex(CURRENCY).nullable().optional(),
    decision_ref: z.string().regex(DECISION_REF).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    const entry = lookupAction(v.action)
    if (!entry) {
      ctx.addIssue({
        code: "custom",
        path: ["action"],
        message: "unknown action",
      })
      return
    }
    if (v.level >= 3 && hasOutsideEffect(entry) && !v.decision_ref) {
      ctx.addIssue({
        code: "custom",
        path: ["decision_ref"],
        message:
          "level 3 or higher for an external or financial action needs an owner decision_ref",
      })
    }
    if (v.level > 3 && entry.approval_gated && !v.decision_ref) {
      ctx.addIssue({
        code: "custom",
        path: ["decision_ref"],
        message:
          "above level 3 an approval-gated action needs an owner decision_ref",
      })
    }
    if ((v.max_amount_minor ?? null) !== null && !v.currency) {
      ctx.addIssue({
        code: "custom",
        path: ["currency"],
        message: "max_amount_minor needs a currency",
      })
    }
    if ((v.max_amount_minor ?? null) === null && v.currency) {
      ctx.addIssue({
        code: "custom",
        path: ["currency"],
        message: "currency only goes with max_amount_minor",
      })
    }
  })
export type AutonomyInput = z.input<typeof autonomyInput>

export const pauseInput = z
  .strictObject({
    scope: z.enum(PAUSE_SCOPES),
    target: id.nullable().optional(),
    reason: z.string().regex(CODE),
  })
  .superRefine((v, ctx) => {
    const t = v.target ?? null
    const issue = (message: string) =>
      ctx.addIssue({ code: "custom", path: ["target"], message })
    switch (v.scope) {
      case "store":
      case "agent":
        if (!t) issue(`${v.scope} pause needs a target`)
        break
      case "action_category":
        if (!t || !(ACTION_CATEGORIES as readonly string[]).includes(t)) {
          issue("target must be read, controlled or restricted")
        }
        break
      case "supplier_orders":
        break
      default:
        if (t) issue(`${v.scope} pause has no target`)
    }
  })
export type PauseInput = z.input<typeof pauseInput>

export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {})
  if (r.success) return r.data
  const issue = r.error.issues[0]
  throw bad(
    "invalid_request",
    `${issue.path.join(".") || "input"}: ${issue.message}`.slice(0, 300)
  )
}

export function autonomyScopeKey(v: {
  action: string
  agent_id?: string | null
  store_id?: string | null
  market?: string | null
  supplier_id?: string | null
  risk?: string | null
}): string {
  return canonicalJson([
    v.action,
    v.agent_id ?? null,
    v.store_id ?? null,
    v.market ?? null,
    v.supplier_id ?? null,
    v.risk ?? null,
  ])
}

export function pauseScopeKey(
  scope: PauseScopeKind,
  target: string | null | undefined
): string {
  return canonicalJson([scope, target ?? null])
}

export function accountKey(v: {
  category: string
  mode: string
  store_id?: string | null
  period: string
  period_start: Date
  currency: string
}): string {
  return canonicalJson([
    v.category,
    v.mode,
    v.store_id ?? null,
    v.period,
    v.period_start.toISOString(),
    v.currency,
  ])
}

export type ReservationState =
  "reserved" | "committed" | "confirmed" | "released" | "uncertain"
export type Outcome = {
  status: "succeeded" | "failed" | "uncertain"
  amount_minor?: number
}

/**
 * confirm's mapping (6.1): succeeded with amount → confirmed at that amount;
 * succeeded without → committed; failed → released; uncertain → uncertain.
 * A repeat of the same outcome changes nothing. Committed can still become
 * confirmed (the provider reported the amount later) or uncertain, never
 * released by confirm (review L5). Once confirmed, released or uncertain,
 * only an admin resolution changes it.
 */
export function nextReservation(
  current: { state: ReservationState; amount_minor: number },
  outcome: Outcome
): { state: ReservationState; amount_minor: number } | "noop" | "conflict" {
  const hasAmount = outcome.amount_minor !== undefined
  let target: { state: ReservationState; amount_minor: number }
  switch (outcome.status) {
    case "succeeded":
      target = hasAmount
        ? { state: "confirmed", amount_minor: outcome.amount_minor as number }
        : { state: "committed", amount_minor: current.amount_minor }
      break
    case "failed":
      target = { state: "released", amount_minor: current.amount_minor }
      break
    case "uncertain":
      target = { state: "uncertain", amount_minor: current.amount_minor }
      break
  }
  if (
    target.state === current.state &&
    target.amount_minor === current.amount_minor
  )
    return "noop"
  if (current.state === "reserved") return target
  if (current.state === "committed") {
    // Review L5: money may already have left; only an admin releases it.
    if (target.state === "committed") return "noop"
    if (target.state === "confirmed" || target.state === "uncertain")
      return target
    return "conflict"
  }
  return "conflict"
}

export const outcomeInput = z.strictObject({
  status: z.enum(["succeeded", "failed", "uncertain"]),
  amount_minor: minor.optional(),
})

/** Start of the spending window of an account at `now` (UTC). */
export function windowStart(
  period: "day" | "month" | "total",
  periodStart: Date,
  now: Date
): Date {
  if (period === "total") return periodStart
  const start =
    period === "day"
      ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  return new Date(Math.max(start, periodStart.getTime()))
}

/** Effective approval decision: a pending approval past its expiry reads as expired. */
export function effectiveDecision<D extends string>(
  decision: D,
  expires_at: Date,
  now: Date
): D | "expired" {
  return decision === "pending" && expires_at.getTime() <= now.getTime()
    ? "expired"
    : decision
}
