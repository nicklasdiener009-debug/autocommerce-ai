import { createHash } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import type { Authorization } from "../../lib/ops/governance-port"
import {
  REFUND_REQUEST,
  RETURN_REQUEST,
  type RefundStatus,
  type ReturnStatus,
} from "../../lib/order-ops/states"
import {
  RISK_RULE_VERSION,
  type RiskAssessmentResult,
} from "../../lib/order-ops/risk"
import { PostPurchaseError } from "../../lib/post-purchase/errors"
import {
  COMMITTED_REFUND_STATUSES,
  PENDING_REFUND_STATUSES,
  REFUND_REASON_CODES,
  checkRefundAmount,
  classifyLookup,
  classifyProviderOutcome,
  refundCapacity,
  type AttemptState,
  type Classified,
  type ProviderLookup,
  type ProviderOutcome,
  type RefundReasonCode,
  REVERSED_CODE,
} from "../../lib/post-purchase/refunds"
import {
  assertReturnable,
  LIVE_RETURN_STATUSES,
  RETURN_REASON_CODES,
  returnPolicySchema,
  returnRefundCap,
  type ReturnEvaluation,
  type ReturnPolicy,
  type ReturnReasonCode,
} from "../../lib/post-purchase/returns"
import PostPurchaseTransition from "./models/post-purchase-transition"
import RefundRequest from "./models/refund-request"
import ReturnRequest from "./models/return-request"
import RiskAssessment from "./models/risk-assessment"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type Actor = { type: "admin" | "system" | "agent"; id: string }

/** Captured-payment facts read from Medusa in the app container (route or workflow step). */
export type PaymentFacts = {
  payment_id: string
  provider_id: string
  /** Stripe PaymentIntent id; null when the provider has none. */
  provider_payment_ref: string | null
  currency: string
  captured_minor: number
  /** Refunded at the provider as Medusa records it. */
  provider_refunded_minor: number
}

export type RefundRow = {
  id: string
  store_id: string
  order_id: string
  return_request_id: string | null
  payment_id: string
  provider_id: string
  provider_payment_ref: string | null
  currency: string
  amount_minor: number
  reason_code: RefundReasonCode
  status: RefundStatus
  idempotency_key: string
  requested_by_type: Actor["type"]
  requested_by_id: string
  attempt: number
  attempt_state: AttemptState | null
  outcome_code: string | null
  governance_key: string | null
  governance_seq: number
  policy_version: string | null
  approval_request_id: string | null
  approval_id: string | null
  provider_refund_id: string | null
  provider_status: string | null
  sent_at: Date | null
  succeeded_at: Date | null
  ledger_entry_id: string | null
  governance_confirmed_at: Date | null
  created_at: Date
}

export type ReturnRow = {
  id: string
  store_id: string
  order_id: string
  market: string | null
  status: ReturnStatus
  reason_code: ReturnReasonCode
  lines: { order_line_id: string; quantity: number }[]
  policy: ReturnPolicy
  policy_source: string
  evaluation: ReturnEvaluation
  supplier_return_required: boolean
  supplier_requirements: ReturnPolicy["supplier_requirements"]
  supplier_return_ref: string | null
  refund_request_id: string | null
  idempotency_key: string
  requested_by_type: Actor["type"]
  requested_by_id: string
  approval_id: string | null
  received_at: Date | null
  closed_at: Date | null
  created_at: Date
}

export type RiskRow = {
  id: string
  store_id: string
  order_id: string
  rule_version: string
  score: number
  level: "low" | "medium" | "high"
  decision: "pass" | "risk_review"
  reasons: string[]
  facts: Record<string, unknown>
  facts_hash: string
  exception_id: string | null
  assessed_by_type: Actor["type"]
  assessed_by_id: string
  assessed_at: Date
}

export type TransitionRow = {
  id: string
  subject_type: "refund_request" | "return_request"
  subject_id: string
  from_status: string | null
  to_status: string
  actor_type: Actor["type"]
  actor_id: string
  reason_code: string
  evidence_ref: string | null
  at: Date
}

/** What a recorded provider answer did, for the workflow to confirm, book and escalate. */
export type OutcomeRecord = {
  refund: RefundRow
  classified: Classified
  /** False when the answer was for an older attempt or the request had already moved on. */
  applied: boolean
  /** A not-applied answer that carries a live refund object: possible double payout. */
  late_refund: boolean
}

// ----- validation ------------------------------------------------------------------

const ID = /^[A-Za-z0-9_-]{1,128}$/
const id = z.string().regex(ID)
const code = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
const ref = z.string().regex(/^[A-Za-z0-9_:.\/-]{1,200}$/)
const minor = z
  .number()
  .int()
  .min(0)
  .refine(Number.isSafeInteger, "must be a safe integer")
const currency = z.string().regex(/^[a-z]{3}$/)
const actorSchema = z.strictObject({
  type: z.enum(["admin", "system", "agent"]),
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
})
const clientKey = z.string().regex(/^[A-Za-z0-9_:.-]{8,128}$/)

const paymentSchema = z.strictObject({
  payment_id: id,
  provider_id: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
  provider_payment_ref: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,255}$/)
    .nullable(),
  currency,
  captured_minor: minor,
  provider_refunded_minor: minor,
})

const createRefundSchema = z.strictObject({
  store_id: id,
  order_id: id,
  payment: paymentSchema,
  amount_minor: minor.refine((n) => n > 0, "must be positive"),
  currency,
  reason_code: z.enum(REFUND_REASON_CODES),
  return_request_id: id.nullable().optional(),
  /**
   * B119-08 D1: the order's paid line and shipping totals, read by the flow
   * from Medusa. With a return_request_id the amount is capped at the
   * return's value (lines, plus shipping on the completing return).
   */
  return_value: z
    .strictObject({
      ordered: z
        .array(
          z.strictObject({
            order_line_id: id,
            quantity: z.number().int().min(0),
            total_minor: minor.nullable(),
          })
        )
        .max(500),
      shipping_total_minor: minor.nullable(),
      /**
       * B125-07 + B165-06: units the supplier cancelled per line (the flow
       * reads them with supplierCancelledQuantities). Counted as returned
       * only when the order has a committed `order_cancelled` refund.
       */
      cancelled: z
        .array(
          z.strictObject({
            order_line_id: id,
            quantity: z.number().int().min(1),
          })
        )
        .max(500)
        .optional(),
    })
    .optional(),
  idempotency_key: clientKey,
  actor: actorSchema,
})
export type CreateRefundInput = z.input<typeof createRefundSchema>

/** B171-11: closing a received return (the flow reads payment and order values). */
const closeReturnSchema = z.strictObject({
  return_request_id: id,
  store_id: id,
  reason_code: code,
  evidence_ref: ref.nullable().optional(),
  payment: createRefundSchema.shape.payment,
  return_value: createRefundSchema.shape.return_value.unwrap(),
  actor: actorSchema,
})
export type CloseReturnInput = z.input<typeof closeReturnSchema>

const lineSchema = z.strictObject({
  order_line_id: id,
  quantity: z.number().int().min(1).max(1000),
})
const createReturnSchema = z.strictObject({
  store_id: id,
  order_id: id,
  market: z
    .string()
    .regex(/^[a-z]{2}$/)
    .nullable(),
  lines: z.array(lineSchema).min(1).max(100),
  /** B119-08 D2: the order's line quantities (Medusa); checked against live returns. */
  ordered: z
    .array(
      z.strictObject({
        order_line_id: id,
        quantity: z.number().int().min(0),
      })
    )
    .max(500)
    .optional(),
  reason_code: z.enum(RETURN_REASON_CODES),
  idempotency_key: clientKey,
  policy: returnPolicySchema,
  policy_source: z.string().min(1).max(200),
  evaluation: z.object({
    within_policy: z.boolean(),
    reasons: z.array(z.string()),
    recommendation: z.enum(["authorise", "review"]),
    legal_rights: z.literal("not_decided_by_code"),
    supplier_return_required: z.boolean(),
  }),
  actor: actorSchema,
})
export type CreateReturnInput = z.input<typeof createReturnSchema>

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value)
  if (r.success) return r.data
  const issue = r.error.issues[0]
  throw new PostPurchaseError(
    "invalid_request",
    400,
    `${issue.path.join(".") || "input"}: ${issue.message}`.slice(0, 200)
  )
}

const requireId = (v: unknown, label: string) => {
  if (typeof v !== "string" || !ID.test(v))
    throw new PostPurchaseError("invalid_request", 400, `${label} is invalid`)
  return v
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`
      )
      .join(",")}}`
  return JSON.stringify(v ?? null)
}
export const hashOf = (v: unknown) =>
  createHash("sha256").update(canonical(v)).digest("hex")

// ----- row mapping -----------------------------------------------------------------

const date = (v: unknown) => (v ? new Date(v as string) : null)
const json = (v: unknown) =>
  typeof v === "string" ? JSON.parse(v) : (v ?? null)
const int = (v: unknown) => {
  const n = Number(v)
  if (!Number.isSafeInteger(n))
    throw new PostPurchaseError(
      "stored_value_invalid",
      409,
      "a stored amount is not a safe integer"
    )
  return n
}

const toRefund = (r: Record<string, any>): RefundRow => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id,
  return_request_id: r.return_request_id ?? null,
  payment_id: r.payment_id,
  provider_id: r.provider_id,
  provider_payment_ref: r.provider_payment_ref ?? null,
  currency: r.currency,
  amount_minor: int(r.amount_minor),
  reason_code: r.reason_code,
  status: r.status,
  idempotency_key: r.idempotency_key,
  requested_by_type: r.requested_by_type,
  requested_by_id: r.requested_by_id,
  attempt: int(r.attempt),
  attempt_state: r.attempt_state ?? null,
  outcome_code: r.outcome_code ?? null,
  governance_key: r.governance_key ?? null,
  governance_seq: int(r.governance_seq ?? 0),
  policy_version: r.policy_version ?? null,
  approval_request_id: r.approval_request_id ?? null,
  approval_id: r.approval_id ?? null,
  provider_refund_id: r.provider_refund_id ?? null,
  provider_status: r.provider_status ?? null,
  sent_at: date(r.sent_at),
  succeeded_at: date(r.succeeded_at),
  ledger_entry_id: r.ledger_entry_id ?? null,
  governance_confirmed_at: date(r.governance_confirmed_at),
  created_at: new Date(r.created_at),
})

const toReturn = (r: Record<string, any>): ReturnRow => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id,
  market: r.market ?? null,
  status: r.status,
  reason_code: r.reason_code,
  lines: json(r.lines),
  policy: json(r.policy),
  policy_source: r.policy_source,
  evaluation: json(r.evaluation),
  supplier_return_required: r.supplier_return_required,
  supplier_requirements: json(r.supplier_requirements),
  supplier_return_ref: r.supplier_return_ref ?? null,
  refund_request_id: r.refund_request_id ?? null,
  idempotency_key: r.idempotency_key,
  requested_by_type: r.requested_by_type,
  requested_by_id: r.requested_by_id,
  approval_id: r.approval_id ?? null,
  received_at: date(r.received_at),
  closed_at: date(r.closed_at),
  created_at: new Date(r.created_at),
})

const toRisk = (r: Record<string, any>): RiskRow => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id,
  rule_version: r.rule_version,
  score: int(r.score),
  level: r.level,
  decision: r.decision,
  reasons: json(r.reasons),
  facts: json(r.facts),
  facts_hash: r.facts_hash,
  exception_id: r.exception_id ?? null,
  assessed_by_type: r.assessed_by_type,
  assessed_by_id: r.assessed_by_id,
  assessed_at: new Date(r.assessed_at),
})

const toTransition = (r: Record<string, any>): TransitionRow => ({
  id: r.id,
  subject_type: r.subject_type,
  subject_id: r.subject_id,
  from_status: r.from_status ?? null,
  to_status: r.to_status,
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  reason_code: r.reason_code,
  evidence_ref: r.evidence_ref ?? null,
  at: new Date(r.at),
})

const notFound = (what: string) =>
  new PostPurchaseError(`${what}_not_found`, 404, `${what} not found`)
const conflict = () =>
  new PostPurchaseError(
    "idempotency_conflict",
    409,
    "this idempotency_key was already used for a different request"
  )
const invalidState = (message: string) =>
  new PostPurchaseError("invalid_state", 409, message)
const requireAdmin = (actor: Actor) => {
  if (actor.type !== "admin")
    throw new PostPurchaseError(
      "admin_required",
      403,
      "only an admin user may do this"
    )
}
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new PostPurchaseError(
    "write_forbidden",
    403,
    "post-purchase records are written only through the post_purchase service"
  )
}

const inList = (list: readonly string[]) => list.map((s) => `'${s}'`).join(", ")
const COMMITTED = inList(COMMITTED_REFUND_STATUSES)
const PENDING = inList(PENDING_REFUND_STATUSES)

/**
 * Post-purchase storage: risk assessments, returns and refund requests
 * (commerce-operations.md 4.1, 4.8; brief AG-009-03).
 *
 * - Refund amounts are checked under a per-order transaction lock
 *   (`pg_advisory_xact_lock` on the order id): every create and every retry
 *   of one order runs one after another, so the sum of committed refund
 *   requests never exceeds captured minus refunded, also when no refund row
 *   exists yet (a row lock alone cannot lock rows that do not exist).
 * - Idempotent on the caller's key, scoped by store: a repeat with the same
 *   content returns the first row; different content is 409.
 * - Transitions follow the frozen machines in src/lib/order-ops/states.ts
 *   and are stored append-only. `succeeded` is set only from the provider's
 *   refund object (classifyProviderOutcome).
 * - The service never calls Stripe, governance or other modules (isolated
 *   module container): the workflow passes the Authorization and the
 *   provider answer in.
 */
/**
 * IR-W2-136 M1: a refund the provider reversed after it was booked keeps its
 * ledger link until the reversing correction is written; retry and cancel
 * wait for it, so the correction is never lost (the flows finish it first).
 */
function assertNoPendingReversal(r: RefundRow) {
  if (
    r.status === "failed" &&
    r.outcome_code === REVERSED_CODE &&
    r.ledger_entry_id !== null
  )
    throw new PostPurchaseError(
      "ledger_reversal_pending",
      409,
      "the ledger reversal of this refund is not written yet; try again later"
    )
}

class PostPurchaseModuleService extends MedusaService({
  RefundRequest,
  ReturnRequest,
  RiskAssessment,
  PostPurchaseTransition,
}) {
  createRefundRequests = refuse
  updateRefundRequests = refuse
  deleteRefundRequests = refuse
  softDeleteRefundRequests = refuse
  restoreRefundRequests = refuse
  createReturnRequests = refuse
  updateReturnRequests = refuse
  deleteReturnRequests = refuse
  softDeleteReturnRequests = refuse
  restoreReturnRequests = refuse
  createRiskAssessments = refuse
  updateRiskAssessments = refuse
  deleteRiskAssessments = refuse
  softDeleteRiskAssessments = refuse
  restoreRiskAssessments = refuse
  createPostPurchaseTransitions = refuse
  updatePostPurchaseTransitions = refuse
  deletePostPurchaseTransitions = refuse
  softDeletePostPurchaseTransitions = refuse
  restorePostPurchaseTransitions = refuse

  // ===== refunds =====================================================================

  /** Creates a refund request (status `requested`) if the amount fits under the order lock. */
  @InjectManager()
  async createRefundRequest(
    input: CreateRefundInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ refund: RefundRow; created: boolean }> {
    return this.createRefundRequest_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async createRefundRequest_(
    input: CreateRefundInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ refund: RefundRow; created: boolean }> {
    const x = check(createRefundSchema, input)
    const sql = sharedContext.transactionManager as unknown as Sql
    const key = `${x.store_id}:${x.idempotency_key}`
    const request_hash = hashOf({
      order_id: x.order_id,
      payment_id: x.payment.payment_id,
      amount_minor: x.amount_minor,
      currency: x.currency,
      reason_code: x.reason_code,
      return_request_id: x.return_request_id ?? null,
    })
    await this.lockOrder(sql, x.order_id)
    const existing = await sql.execute(
      `select * from "refund_request" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (existing[0]) {
      if (existing[0].request_hash !== request_hash) throw conflict()
      return { refund: toRefund(existing[0]), created: false }
    }
    if (x.currency !== x.payment.currency)
      throw new PostPurchaseError(
        "currency_mismatch",
        409,
        "the refund currency differs from the payment currency"
      )
    if (x.return_request_id) {
      const ret = await sql.execute(
        `select * from "return_request" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
        [x.return_request_id, x.store_id]
      )
      if (!ret[0] || ret[0].order_id !== x.order_id) throw notFound("return")
      if (ret[0].status !== "received")
        throw invalidState("a return is refunded only once it is received")
      if (ret[0].refund_request_id)
        throw invalidState("this return already has a refund request")
      // IR-W2-109 L2: a return-linked refund is always capped; a caller
      // that does not send the order's values is refused (fail closed).
      if (!x.return_value)
        throw new PostPurchaseError(
          "return_value_required",
          409,
          "a refund linked to a return needs the order's line and shipping totals"
        )
      {
        const cap = await this.returnCap(sql, toReturn(ret[0]), x.return_value)
        if (x.amount_minor > cap.max_minor)
          throw new PostPurchaseError(
            "refund_exceeds_return",
            409,
            "the amount is more than the returned lines (and, on a full return, the shipping) were paid",
            cap
          )
      }
    }
    const committed = await this.committedMinor(sql, x.order_id, null)
    checkRefundAmount(
      x.amount_minor,
      refundCapacity({
        captured_minor: x.payment.captured_minor,
        provider_refunded_minor: x.payment.provider_refunded_minor,
        committed_minor: committed,
      })
    )
    const refundId = generateEntityId(undefined, "pprfd")
    const rows = await sql.execute(
      `insert into "refund_request" ("id", "store_id", "order_id", "return_request_id", "payment_id", "provider_id", "provider_payment_ref", "currency", "amount_minor", "reason_code", "status", "idempotency_key", "request_hash", "requested_by_type", "requested_by_id", "attempt")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, 0) returning *`,
      [
        refundId,
        x.store_id,
        x.order_id,
        x.return_request_id ?? null,
        x.payment.payment_id,
        x.payment.provider_id,
        x.payment.provider_payment_ref,
        x.currency,
        x.amount_minor,
        x.reason_code,
        key,
        request_hash,
        x.actor.type,
        x.actor.id,
      ]
    )
    await this.addTransition(sql, {
      subject_type: "refund_request",
      subject_id: refundId,
      store_id: x.store_id,
      from: null,
      to: "requested",
      actor: x.actor,
      reason_code: x.reason_code,
    })
    if (x.return_request_id) {
      await sql.execute(
        `update "return_request" set "refund_request_id" = ?, "updated_at" = now() where "id" = ?`,
        [refundId, x.return_request_id]
      )
    }
    return { refund: toRefund(rows[0]), created: true }
  }

  /** requested -> awaiting_approval (the request goes to governance). */
  @InjectManager()
  async submitRefundForApproval(
    input: { refund_request_id: string; store_id: string; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.submitRefundForApproval_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async submitRefundForApproval_(
    input: { refund_request_id: string; store_id: string; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const actor = check(actorSchema, input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    if (r.status === "awaiting_approval") return r
    return this.moveRefund(
      sql,
      r,
      "awaiting_approval",
      actor,
      "sent_for_approval"
    )
  }

  /**
   * Records a governance answer other than allow. Nothing changes state; the
   * approval request id is kept so the admin can find it.
   */
  @InjectManager()
  async recordRefundGovernance(
    input: {
      refund_request_id: string
      store_id: string
      authorization: Authorization
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.recordRefundGovernance_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordRefundGovernance_(
    input: {
      refund_request_id: string
      store_id: string
      authorization: Authorization
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    const a = input.authorization
    if (a.decision === "allow")
      throw new PostPurchaseError(
        "invalid_request",
        400,
        "an allow decision starts a submission"
      )
    const rows = await sql.execute(
      `update "refund_request" set "policy_version" = ?, "approval_request_id" = coalesce(?, "approval_request_id"), "updated_at" = now() where "id" = ? returning *`,
      [
        String(a.policy_version).slice(0, 100),
        a.decision === "require_approval" ? a.approval_request_id : null,
        r.id,
      ]
    )
    return toRefund(rows[0])
  }

  /**
   * Starts submission attempt `attempt` with an allow Authorization:
   * (awaiting_approval ->) approved -> submitted, committed before the
   * provider call. Exactly one caller wins an attempt number; a concurrent
   * caller (which got the same allow back for the same key) gets 409
   * `submission_in_progress` and must not confirm that key.
   */
  @InjectManager()
  async beginRefundSubmission(
    input: {
      refund_request_id: string
      store_id: string
      attempt: number
      governance_key: string
      authorization: Authorization
      actor: Actor
      /**
       * Fresh payment facts of the refund's payment: the amount is re-checked
       * against them (B132-02). Required to resubmit a failed refund.
       */
      retry_payment?: PaymentFacts | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.beginRefundSubmission_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async beginRefundSubmission_(
    input: {
      refund_request_id: string
      store_id: string
      attempt: number
      governance_key: string
      authorization: Authorization
      actor: Actor
      /**
       * Fresh payment facts of the refund's payment: the amount is re-checked
       * against them (B132-02). Required to resubmit a failed refund.
       */
      retry_payment?: PaymentFacts | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const actor = check(actorSchema, input.actor)
    if (input.authorization?.decision !== "allow")
      throw new PostPurchaseError(
        "governance_denied",
        403,
        "a refund is submitted only with an allow decision"
      )
    const sql = sharedContext.transactionManager as unknown as Sql
    const peek = await this.getRefundRow(
      sql,
      input.refund_request_id,
      input.store_id
    )
    // A failed refund frees its share of the captured money, so resubmitting
    // it re-checks the amount under the order lock. Taken always (IR-W2-07
    // L2), before the row lock, the same order as createRefundRequest.
    await this.lockOrder(sql, peek.order_id)
    let r = await this.lockRefund(sql, peek.id, input.store_id)
    if (
      !Number.isSafeInteger(input.attempt) ||
      input.attempt !== r.attempt + 1 ||
      (r.status !== "awaiting_approval" &&
        r.status !== "approved" &&
        r.status !== "failed")
    )
      throw new PostPurchaseError(
        "submission_in_progress",
        409,
        "this refund was already submitted or changed; reload it"
      )
    if (!r.provider_payment_ref)
      throw new PostPurchaseError(
        "payment_ref_missing",
        409,
        "the payment has no provider reference to refund"
      )
    if (r.status === "failed") {
      // failed -> approved is admin only (frozen machine); checked again here.
      requireAdmin(actor)
      assertNoPendingReversal(r)
      if (!input.retry_payment)
        throw invalidState("a failed refund is resubmitted with payment facts")
      if (r.governance_key && !r.governance_confirmed_at)
        throw new PostPurchaseError(
          "governance_unconfirmed",
          409,
          "the previous attempt is not confirmed to governance; reconcile first"
        )
    }
    // B132-02: the captured money may have been refunded elsewhere since the
    // request was created (Medusa admin, Stripe dashboard), so every
    // submission with fresh payment facts re-checks the amount under the
    // order lock, before anything is sent to Stripe.
    if (input.retry_payment) {
      const payment = check(paymentSchema, input.retry_payment)
      if (
        payment.payment_id !== r.payment_id ||
        payment.currency !== r.currency
      )
        throw invalidState("the payment facts do not belong to this refund")
      checkRefundAmount(
        r.amount_minor,
        refundCapacity({
          captured_minor: payment.captured_minor,
          provider_refunded_minor: payment.provider_refunded_minor,
          committed_minor: await this.committedMinor(sql, r.order_id, r.id),
        })
      )
    }
    if (r.status === "awaiting_approval" || r.status === "failed")
      r = await this.moveRefund(
        sql,
        r,
        "approved",
        actor,
        r.status === "failed" ? "admin_retry" : "governance_allow"
      )
    r = await this.moveRefund(sql, r, "submitted", actor, "provider_submit")
    const rows = await sql.execute(
      `update "refund_request" set "attempt" = ?, "attempt_state" = 'sent', "outcome_code" = null, "provider_refund_id" = null, "provider_status" = null, "governance_confirmed_at" = null, "governance_key" = ?, "policy_version" = ?, "approval_id" = ?, "sent_at" = now(), "updated_at" = now() where "id" = ? returning *`,
      [
        input.attempt,
        input.governance_key,
        String(input.authorization.policy_version).slice(0, 100),
        input.authorization.approval_id ?? null,
        r.id,
      ]
    )
    return toRefund(rows[0])
  }

  /**
   * Records the provider's answer to attempt `attempt` (from the create call
   * or a later lookup). An answer for an older attempt, or for a request that
   * is no longer `submitted`, is not applied.
   */
  @InjectManager()
  async recordRefundOutcome(
    input: {
      refund_request_id: string
      store_id: string
      attempt: number
      answer:
        | { source: "create"; outcome: ProviderOutcome }
        | {
            source: "lookup"
            lookup: ProviderLookup
            /** Defaults to the database clock, the same clock as sent_at. */
            now?: Date
            settle_ms: number
          }
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OutcomeRecord> {
    return this.recordRefundOutcome_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordRefundOutcome_(
    input: {
      refund_request_id: string
      store_id: string
      attempt: number
      answer:
        | { source: "create"; outcome: ProviderOutcome }
        | {
            source: "lookup"
            lookup: ProviderLookup
            /** Defaults to the database clock, the same clock as sent_at. */
            now?: Date
            settle_ms: number
          }
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<OutcomeRecord> {
    const actor = check(actorSchema, input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    let r = await this.lockRefund(sql, input.refund_request_id, input.store_id)
    const expected = { amount_minor: r.amount_minor, currency: r.currency }
    let classified: Classified
    if (input.answer.source === "create") {
      classified = classifyProviderOutcome(expected, input.answer.outcome)
    } else {
      if (!r.sent_at) throw invalidState("this refund was never sent")
      const c = classifyLookup(
        expected,
        input.answer.lookup,
        r.sent_at,
        input.answer.now ?? (await this.dbNow(sql)),
        input.answer.settle_ms
      )
      if ("too_early" in c)
        throw new PostPurchaseError(
          "reconcile_too_early",
          409,
          "the provider may still be processing this refund; try again later"
        )
      classified = c
    }
    const refund =
      input.answer.source === "create"
        ? input.answer.outcome.kind === "refund"
          ? input.answer.outcome.refund
          : null
        : input.answer.lookup.kind === "found"
          ? input.answer.lookup.refund
          : null
    if (r.status !== "submitted" || input.attempt !== r.attempt) {
      // A refund object that arrives for an attempt we no longer wait for may
      // mean money moved twice: the workflow escalates it.
      const late_refund =
        !!refund &&
        refund.status !== "failed" &&
        refund.status !== "canceled" &&
        (input.attempt !== r.attempt || refund.id !== r.provider_refund_id)
      return { refund: r, classified, applied: false, late_refund }
    }
    if (classified.next !== "submitted") {
      r = await this.moveRefund(
        sql,
        r,
        classified.next,
        actor,
        classified.code,
        refund?.id ?? null
      )
    }
    const rows = await sql.execute(
      `update "refund_request" set "attempt_state" = ?, "outcome_code" = ?, "provider_refund_id" = coalesce(?, "provider_refund_id"), "provider_status" = coalesce(?, "provider_status"), "succeeded_at" = case when ? then now() else "succeeded_at" end, "updated_at" = now() where "id" = ? returning *`,
      [
        classified.attempt_state,
        classified.code,
        refund?.id ?? null,
        refund?.status ?? null,
        classified.next === "succeeded",
        r.id,
      ]
    )
    return {
      refund: toRefund(rows[0]),
      classified,
      applied: true,
      late_refund: false,
    }
  }

  /** Stores the ledger entry written for a succeeded refund (once). */
  @InjectManager()
  async markRefundBooked(
    input: {
      refund_request_id: string
      store_id: string
      ledger_entry_id: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.markRefundBooked_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async markRefundBooked_(
    input: {
      refund_request_id: string
      store_id: string
      ledger_entry_id: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    // IR-W2-136 L1: a booking that lost the race with a provider reversal
    // is still linked, so the reversal's sweep corrects it (never orphaned).
    const reversedUnbooked =
      r.status === "failed" &&
      r.outcome_code === REVERSED_CODE &&
      r.ledger_entry_id === null
    if (r.status !== "succeeded" && !reversedUnbooked)
      throw invalidState("only a succeeded refund is booked")
    const entry = requireId(input.ledger_entry_id, "ledger_entry_id")
    if (r.ledger_entry_id && r.ledger_entry_id !== entry)
      throw invalidState("this refund is already booked to another entry")
    const rows = await sql.execute(
      `update "refund_request" set "ledger_entry_id" = ?, "updated_at" = now() where "id" = ? returning *`,
      [entry, r.id]
    )
    return toRefund(rows[0])
  }

  /**
   * failed -> succeeded (IR-W2-31 M2): the provider lookup of attempt
   * `found_attempt` found its refund succeeded, in exactly the requested
   * amount and currency, after the request was recorded failed. Bound to the
   * current attempt that was checked; the caller books and confirms it.
   */
  @InjectManager()
  async resolveFailedAsSucceeded(
    input: {
      refund_request_id: string
      store_id: string
      checked_attempt: number
      found_attempt: number
      refund: {
        id: string
        status: string
        amount_minor: number
        currency: string
      }
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.resolveFailedAsSucceeded_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async resolveFailedAsSucceeded_(
    input: {
      refund_request_id: string
      store_id: string
      checked_attempt: number
      found_attempt: number
      refund: {
        id: string
        status: string
        amount_minor: number
        currency: string
      }
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const actor = check(actorSchema, input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    let r = await this.lockRefund(sql, input.refund_request_id, input.store_id)
    if (r.status !== "failed" || input.checked_attempt !== r.attempt)
      throw invalidState("the refund changed; reload it")
    if (
      !Number.isSafeInteger(input.found_attempt) ||
      input.found_attempt < 1 ||
      input.found_attempt > r.attempt
    )
      throw invalidState("no such attempt")
    const f = input.refund
    if (
      classifyProviderOutcome(
        { amount_minor: r.amount_minor, currency: r.currency },
        { kind: "refund", refund: f as never }
      ).next !== "succeeded"
    )
      throw invalidState(
        "only a succeeded provider refund of the exact amount resolves it"
      )
    const ref = requireId(f.id, "provider_refund_id")
    r = await this.moveRefund(
      sql,
      r,
      "succeeded",
      actor,
      "provider_refund_found",
      ref
    )
    const rows = await sql.execute(
      `update "refund_request" set "attempt_state" = 'succeeded', "outcome_code" = ?, "provider_refund_id" = ?, "provider_status" = ?, "succeeded_at" = now(), "updated_at" = now() where "id" = ? returning *`,
      [`provider_found_a${input.found_attempt}`, ref, f.status, r.id]
    )
    return toRefund(rows[0])
  }

  /**
   * B134-09: the refund request a Stripe refund belongs to, for a provider
   * event (no store context). By the stored provider refund id first, else
   * by the request id Stripe carries in the refund's metadata (an event that
   * arrives before the create answer was recorded). Null when unknown.
   */
  @InjectManager()
  async findRefundForProvider(
    input: { provider_refund_id: string; refund_request_id?: string | null },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const ref = requireId(input.provider_refund_id, "provider_refund_id")
    const byRef = await sql.execute(
      `select * from "refund_request" where "provider_refund_id" = ? and "deleted_at" is null order by "created_at" asc limit 2`,
      [ref]
    )
    if (byRef.length > 1)
      throw invalidState("a provider refund is linked to two requests")
    if (byRef[0]) return toRefund(byRef[0])
    if (!input.refund_request_id) return null
    const rows = await sql.execute(
      `select * from "refund_request" where "id" = ? and "deleted_at" is null`,
      [requireId(input.refund_request_id, "refund_request_id")]
    )
    return rows[0] ? toRefund(rows[0]) : null
  }

  /**
   * B134-09: succeeded -> failed, only on the provider's word (Stripe
   * `refund.failed`): the refund of the current attempt, recorded succeeded
   * and booked, failed afterwards at the bank, so the customer got no money.
   * Outside the generic state machine on purpose (succeeded stays terminal
   * for every other caller). Idempotent: a repeat for the same provider
   * refund returns the row unchanged. The ledger entry id is kept until the
   * caller has written the reversing entry (`markRefundLedgerReversed`).
   */
  @InjectManager()
  async reverseSucceededRefund(
    input: {
      refund_request_id: string
      store_id: string
      provider_refund_id: string
      provider_status: "failed" | "canceled"
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ refund: RefundRow; changed: boolean }> {
    return this.reverseSucceededRefund_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async reverseSucceededRefund_(
    input: {
      refund_request_id: string
      store_id: string
      provider_refund_id: string
      provider_status: "failed" | "canceled"
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ refund: RefundRow; changed: boolean }> {
    const actor = check(actorSchema, input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const ref = requireId(input.provider_refund_id, "provider_refund_id")
    if (
      input.provider_status !== "failed" &&
      input.provider_status !== "canceled"
    )
      throw invalidState("only a failed provider refund reverses a refund")
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    if (r.provider_refund_id !== ref)
      throw invalidState("this provider refund is not the refund's current one")
    if (r.status === "failed" && r.outcome_code === REVERSED_CODE)
      return { refund: r, changed: false }
    if (r.status !== "succeeded")
      throw invalidState("only a succeeded refund is reversed")
    const rows = await sql.execute(
      `update "refund_request" set "status" = 'failed', "attempt_state" = 'failed', "outcome_code" = ?, "provider_status" = ?, "updated_at" = now() where "id" = ? and "status" = 'succeeded' returning *`,
      [REVERSED_CODE, input.provider_status, r.id]
    )
    if (!rows[0]) throw invalidState("the refund changed; reload it")
    await this.addTransition(sql, {
      subject_type: "refund_request",
      subject_id: r.id,
      store_id: r.store_id,
      from: "succeeded",
      to: "failed",
      actor,
      reason_code: REVERSED_CODE,
      evidence_ref: ref,
    })
    return { refund: toRefund(rows[0]), changed: true }
  }

  /** B134-09: drops the ledger link once its reversing entry is written (once). */
  @InjectManager()
  async markRefundLedgerReversed(
    input: {
      refund_request_id: string
      store_id: string
      ledger_entry_id: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.markRefundLedgerReversed_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async markRefundLedgerReversed_(
    input: {
      refund_request_id: string
      store_id: string
      ledger_entry_id: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    const entry = requireId(input.ledger_entry_id, "ledger_entry_id")
    if (r.ledger_entry_id === null) return r
    if (r.status !== "failed" || r.ledger_entry_id !== entry)
      throw invalidState("the refund changed; reload it")
    const rows = await sql.execute(
      `update "refund_request" set "ledger_entry_id" = null, "updated_at" = now() where "id" = ? returning *`,
      [r.id]
    )
    return toRefund(rows[0])
  }

  /**
   * B134-09: how often the provider reversed this refund after it was
   * booked. Each booking after a reversal needs its own ledger key.
   */
  @InjectManager()
  async countProviderReversals(
    refund_request_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(*) as "n" from "post_purchase_transition" where "subject_type" = 'refund_request' and "subject_id" = ? and "from_status" = 'succeeded' and "to_status" = 'failed'`,
      [requireId(refund_request_id, "refund_request_id")]
    )
    return int(rows[0]?.n ?? 0)
  }

  /**
   * Claims the next governance call number of a refund (SEC-0915-57). Every
   * authorize call uses its own key `refundGovernanceKey(id, attempt, seq)`,
   * so a stored allow is never replayed after a refused or lost submission.
   */
  @InjectManager()
  async claimGovernanceSeq(
    input: { refund_request_id: string; store_id: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "refund_request" set "governance_seq" = "governance_seq" + 1, "updated_at" = now() where "id" = ? and "store_id" = ? and "deleted_at" is null returning "governance_seq"`,
      [
        requireId(input.refund_request_id, "refund_request_id"),
        requireId(input.store_id, "store_id"),
      ]
    )
    if (!rows[0]) throw notFound("refund")
    return int(rows[0].governance_seq)
  }

  /**
   * requested | awaiting_approval | failed -> cancelled. A failed refund
   * still holds its amount (SEC-0915-56), because a Stripe refund of one of
   * its attempts may exist; it is cancelled only with `checked_attempt`
   * equal to its current attempt, which the cancel flow passes after every
   * attempt was looked up at the provider and found to have moved no money.
   */
  @InjectManager()
  async cancelRefund(
    input: {
      refund_request_id: string
      store_id: string
      reason_code: string
      actor: Actor
      checked_attempt?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    return this.cancelRefund_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async cancelRefund_(
    input: {
      refund_request_id: string
      store_id: string
      reason_code: string
      actor: Actor
      checked_attempt?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const actor = check(actorSchema, input.actor)
    const reason = check(code, input.reason_code)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockRefund(
      sql,
      input.refund_request_id,
      input.store_id
    )
    if (r.status === "failed") assertNoPendingReversal(r)
    if (r.status === "failed" && input.checked_attempt !== r.attempt)
      throw new PostPurchaseError(
        "provider_check_required",
        409,
        "a failed refund is cancelled only after its attempts were looked up at the provider"
      )
    return this.moveRefund(sql, r, "cancelled", actor, reason)
  }

  /** Records that governance has the final outcome of the current attempt. */
  @InjectManager()
  async markGovernanceConfirmed(
    input: { refund_request_id: string; store_id: string; attempt: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "refund_request" set "governance_confirmed_at" = coalesce("governance_confirmed_at", now()), "updated_at" = now() where "id" = ? and "store_id" = ? and "attempt" = ? and "status" in ('succeeded', 'failed') and "deleted_at" is null returning *`,
      [
        requireId(input.refund_request_id, "refund_request_id"),
        requireId(input.store_id, "store_id"),
        input.attempt,
      ]
    )
    if (!rows[0])
      throw invalidState(
        "only a final outcome of the current attempt is confirmed"
      )
    return toRefund(rows[0])
  }

  /**
   * B135-03 card velocity: other orders of the store whose risk assessment in
   * the window carries the same card fingerprint hash (never the raw
   * fingerprint). Counted on assessments, so every screened paid order counts.
   */
  @InjectManager()
  async countRecentCardOrders(
    input: {
      store_id: string
      card_fingerprint_hash: string
      since: Date
      exclude_order_id: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    if (!/^[0-9a-f]{64}$/.test(input.card_fingerprint_hash))
      throw invalidState("card_fingerprint_hash is invalid")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(distinct "order_id") as "n" from "risk_assessment" where "store_id" = ? and "facts"->>'card_fingerprint_hash' = ? and "assessed_at" >= ? and "order_id" <> ? and "deleted_at" is null`,
      [
        requireId(input.store_id, "store_id"),
        input.card_fingerprint_hash,
        input.since,
        requireId(input.exclude_order_id, "exclude_order_id"),
      ]
    )
    return int(rows[0]?.n ?? 0)
  }

  /** True while any refund of the order may still pay out (brief item 5). */
  @InjectManager()
  async hasPendingRefund(
    order_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select 1 from "refund_request" where "order_id" = ? and "status" in (${PENDING}) and "deleted_at" is null limit 1`,
      [requireId(order_id, "order_id")]
    )
    return rows.length > 0
  }

  /**
   * B185-03: minor units our own Stripe refunds have paid back for the order
   * in that currency (status `succeeded`). These refunds never reach Medusa
   * (the provider's refundPayment stays disabled), so Medusa's
   * `summary.refunded_total` and payment refunds stay 0: every reader of
   * "money already refunded" adds this sum to Medusa's refunds.
   */
  @InjectManager()
  async succeededRefundMinor(
    order_id: string,
    currency: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select coalesce(sum("amount_minor"), 0) as "total" from "refund_request" where "order_id" = ? and lower("currency") = lower(?) and "status" = 'succeeded' and "deleted_at" is null`,
      [requireId(order_id, "order_id"), String(currency ?? "")]
    )
    return int(rows[0]?.total ?? 0)
  }

  /**
   * IR-263: our succeeded refunds of the order in that currency, each with the
   * lines of the return it belongs to (null without a return), for the
   * supplier gate to tell which lines a refund covers. Store-agnostic by
   * order_id like succeededRefundMinor; a read error propagates (fail closed).
   */
  @InjectManager()
  async succeededRefundsForGate(
    order_id: string,
    currency: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    {
      amount_minor: number
      reason_code: string
      return_lines: { order_line_id: string; quantity: number }[] | null
    }[]
  > {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select r."amount_minor", r."reason_code", r."return_request_id", rr."lines" as "return_lines" from "refund_request" r left join "return_request" rr on rr."id" = r."return_request_id" and rr."deleted_at" is null where r."order_id" = ? and lower(r."currency") = lower(?) and r."status" = 'succeeded' and r."deleted_at" is null order by r."created_at", r."id"`,
      [requireId(order_id, "order_id"), String(currency ?? "")]
    )
    return rows.map((r: Record<string, unknown>) => {
      let lines: unknown = r.return_lines ?? null
      if (typeof lines === "string") lines = JSON.parse(lines)
      // A refund naming a return we cannot read: not null (that would read as
      // "no line link"), but a malformed link the gate holds for review.
      if (r.return_request_id && lines === null) lines = "unreadable"
      return {
        amount_minor: int(r.amount_minor),
        reason_code: String(r.reason_code),
        return_lines: lines as
          { order_line_id: string; quantity: number }[] | null,
      }
    })
  }

  @InjectManager()
  async getRefund(
    refund_request_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow & { transitions: TransitionRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const r = await this.getRefundRow(sql, refund_request_id, store_id)
    return {
      ...r,
      transitions: await this.transitionsOf(sql, "refund_request", r.id),
    }
  }

  @InjectManager()
  async listRefunds(
    filter: {
      store_id: string
      order_id?: string
      status?: RefundStatus
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(filter?.store_id, "store_id")]
    if (filter.order_id !== undefined) {
      where.push(`"order_id" = ?`)
      params.push(requireId(filter.order_id, "order_id"))
    }
    if (filter.status !== undefined) {
      if (!REFUND_REQUEST.states.includes(filter.status))
        throw new PostPurchaseError("invalid_request", 400, "status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const rows = await sql.execute(
      `select * from "refund_request" where ${where.join(" and ")} order by "created_at" desc, "id" desc limit ? offset ?`,
      [
        ...params,
        page(filter.limit, 50, 200),
        page(filter.offset, 0, 1_000_000),
      ]
    )
    return rows.map(toRefund)
  }

  /** Marks a refund as just looked at by the sweep (orders the queue fairly). */
  @InjectManager()
  async touchRefundChecked(
    refund_request_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "refund_request" set "updated_at" = clock_timestamp() where "id" = ?`,
      [requireId(refund_request_id, "refund_request_id")]
    )
  }

  /**
   * Refunds a sweep must look at, across stores (oldest first, bounded): sent
   * but unresolved (`submitted`), and final ones whose governance confirm or
   * ledger entry may have been lost.
   */
  @InjectManager()
  async listRefundsToReconcile(
    limit = 25,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "refund_request" where "deleted_at" is null and (
         "status" = 'submitted'
         or ("status" in ('succeeded', 'failed') and "governance_confirmed_at" is null)
         or ("status" = 'succeeded' and "ledger_entry_id" is null)
         or ("status" = 'failed' and "outcome_code" = ? and "ledger_entry_id" is not null)
       ) order by "updated_at" asc, "id" asc limit ?`,
      [REVERSED_CODE, page(limit, 25, 100)]
    )
    return rows.map(toRefund)
  }

  /**
   * B183-09: the refund request a verified Stripe refund event is about,
   * across stores: by our id from the refund metadata, else by the Stripe
   * refund id recorded on the request. Null when none matches. Read errors
   * propagate (the webhook then answers 500 and Stripe retries).
   */
  @InjectManager()
  async findRefundForProviderEvent(
    input: { refund_request_id: string | null; provider_refund_id: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RefundRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const rows =
      input.refund_request_id !== null
        ? await sql.execute(
            `select * from "refund_request" where "id" = ? and "deleted_at" is null limit 1`,
            [requireId(input.refund_request_id, "refund_request_id")]
          )
        : await sql.execute(
            `select * from "refund_request" where "provider_refund_id" = ? and "deleted_at" is null order by "created_at" asc limit 2`,
            [requireId(input.provider_refund_id, "provider_refund_id")]
          )
    // Two requests naming the same Stripe refund cannot be told apart: no match.
    return rows.length === 1 ? toRefund(rows[0]) : null
  }

  // ===== returns =====================================================================

  /** Creates a return (requested -> under_review by intake), idempotent on the caller's key. */
  @InjectManager()
  async createReturnRequest(
    input: CreateReturnInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ return_request: ReturnRow; created: boolean }> {
    return this.createReturnRequest_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async createReturnRequest_(
    input: CreateReturnInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ return_request: ReturnRow; created: boolean }> {
    const x = check(createReturnSchema, input)
    const sql = sharedContext.transactionManager as unknown as Sql
    const key = `${x.store_id}:${x.idempotency_key}`
    const lines = [...x.lines].sort((a, b) =>
      a.order_line_id < b.order_line_id ? -1 : 1
    )
    if (new Set(lines.map((l) => l.order_line_id)).size !== lines.length)
      throw new PostPurchaseError(
        "invalid_request",
        400,
        "lines: each order line appears once"
      )
    const hash = hashOf({
      order_id: x.order_id,
      lines,
      reason_code: x.reason_code,
      market: x.market,
    })
    const existing = await sql.execute(
      `select * from "return_request" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (existing[0]) {
      const e = toReturn(existing[0])
      const same =
        hashOf({
          order_id: e.order_id,
          lines: e.lines,
          reason_code: e.reason_code,
          market: e.market,
        }) === hash
      if (!same) throw conflict()
      return { return_request: e, created: false }
    }
    // IR-W2-109 L2: the quantity check always runs (fail closed).
    if (!x.ordered)
      throw new PostPurchaseError(
        "ordered_required",
        409,
        "a return needs the order's line quantities"
      )
    {
      // One return decision per order at a time: concurrent returns of the
      // same line cannot both pass the quantity check.
      await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
        `pp_return:${x.order_id}`,
      ])
      const live = await sql.execute(
        `select "lines" from "return_request" where "order_id" = ? and "store_id" = ? and "deleted_at" is null and "status" in (${LIVE_RETURN_STATUSES.map(() => "?").join(", ")})`,
        [x.order_id, x.store_id, ...LIVE_RETURN_STATUSES]
      )
      assertReturnable(
        x.ordered,
        live.map((r: any) => json(r.lines)),
        lines
      )
    }
    const returnId = generateEntityId(undefined, "pprtn")
    await sql.execute(
      `insert into "return_request" ("id", "store_id", "order_id", "market", "status", "reason_code", "lines", "policy", "policy_source", "evaluation", "supplier_return_required", "supplier_requirements", "idempotency_key", "requested_by_type", "requested_by_id")
       values (?, ?, ?, ?, 'requested', ?, ?::jsonb, ?::jsonb, ?, ?::jsonb, ?, ?::jsonb, ?, ?, ?)`,
      [
        returnId,
        x.store_id,
        x.order_id,
        x.market,
        x.reason_code,
        JSON.stringify(lines),
        JSON.stringify(x.policy),
        x.policy_source,
        JSON.stringify(x.evaluation),
        x.policy.supplier_return_required,
        JSON.stringify(x.policy.supplier_requirements),
        key,
        x.actor.type,
        x.actor.id,
      ]
    )
    await this.addTransition(sql, {
      subject_type: "return_request",
      subject_id: returnId,
      store_id: x.store_id,
      from: null,
      to: "requested",
      actor: x.actor,
      reason_code: x.reason_code,
    })
    const r = await this.lockReturn(sql, returnId, x.store_id)
    const reviewed = await this.moveReturn(
      sql,
      r,
      "under_review",
      { type: "system", id: "post_purchase_intake" },
      x.evaluation.within_policy ? "within_policy" : "outside_policy"
    )
    return { return_request: reviewed, created: true }
  }

  /**
   * An admin user's decision on a return under review or escalated.
   * Authorising needs an allow Authorization for `return.authorise`.
   */
  @InjectManager()
  async decideReturn(
    input: {
      return_request_id: string
      store_id: string
      decision: "authorise" | "reject" | "escalate"
      reason_code: string
      authorization?: Authorization | null
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow> {
    return this.decideReturn_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async decideReturn_(
    input: {
      return_request_id: string
      store_id: string
      decision: "authorise" | "reject" | "escalate"
      reason_code: string
      authorization?: Authorization | null
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow> {
    const actor = check(actorSchema, input.actor)
    requireAdmin(actor)
    const reason = check(code, input.reason_code)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockReturn(
      sql,
      input.return_request_id,
      input.store_id
    )
    const to: ReturnStatus =
      input.decision === "authorise"
        ? "authorised"
        : input.decision === "reject"
          ? "rejected"
          : "escalated"
    if (to === "authorised" && input.authorization?.decision !== "allow")
      throw new PostPurchaseError(
        "governance_denied",
        403,
        "authorising a return needs an allow decision"
      )
    const moved = await this.moveReturn(sql, r, to, actor, reason)
    if (to === "authorised") {
      const rows = await sql.execute(
        `update "return_request" set "approval_id" = ?, "updated_at" = now() where "id" = ? returning *`,
        [
          input.authorization?.decision === "allow"
            ? (input.authorization.approval_id ?? null)
            : null,
          moved.id,
        ]
      )
      return toReturn(rows[0])
    }
    return moved
  }

  /**
   * authorised -> in_transit | cancelled, in_transit -> received,
   * received -> closed. In transit needs the supplier return reference when
   * the policy requires an RMA; closing needs a linked refund to be settled.
   */
  @InjectManager()
  async advanceReturn(
    input: {
      return_request_id: string
      store_id: string
      to: "in_transit" | "received" | "closed" | "cancelled"
      reason_code: string
      supplier_return_ref?: string | null
      evidence_ref?: string | null
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow> {
    return this.advanceReturn_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async advanceReturn_(
    input: {
      return_request_id: string
      store_id: string
      to: "in_transit" | "received" | "closed" | "cancelled"
      reason_code: string
      supplier_return_ref?: string | null
      evidence_ref?: string | null
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow> {
    const actor = check(actorSchema, input.actor)
    const reason = check(code, input.reason_code)
    const supplierRef =
      input.supplier_return_ref == null
        ? null
        : check(ref, input.supplier_return_ref)
    const evidence =
      input.evidence_ref == null ? null : check(ref, input.evidence_ref)
    if (!["in_transit", "received", "closed", "cancelled"].includes(input.to))
      throw new PostPurchaseError("invalid_request", 400, "to is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lockReturn(
      sql,
      input.return_request_id,
      input.store_id
    )
    if (input.to === "in_transit") {
      const ref_ = supplierRef ?? r.supplier_return_ref
      if (
        r.supplier_return_required &&
        r.supplier_requirements?.rma_required &&
        !ref_
      )
        throw new PostPurchaseError(
          "supplier_return_ref_required",
          409,
          "the supplier needs a return authorisation reference first"
        )
    }
    // B171-11 (DEC return-close-refund): a received return with no linked
    // refund is closed only through closeReturn, which creates the capped
    // refund in the same transaction. Closing here would end the return
    // without the refund it owes (fail closed).
    if (
      input.to === "closed" &&
      r.status === "received" &&
      !r.refund_request_id
    )
      throw new PostPurchaseError(
        "close_needs_refund",
        409,
        "a received return without a refund is closed through closeReturn, which creates its refund"
      )
    if (input.to === "closed" && r.refund_request_id) {
      const refund = await sql.execute(
        `select "status" from "refund_request" where "id" = ?`,
        [r.refund_request_id]
      )
      const s = refund[0]?.status
      if (s !== "succeeded" && s !== "cancelled")
        throw invalidState("the linked refund is not settled yet")
    }
    const moved = await this.moveReturn(
      sql,
      r,
      input.to,
      actor,
      reason,
      evidence
    )
    const rows = await sql.execute(
      `update "return_request" set "supplier_return_ref" = coalesce(?, "supplier_return_ref"), "received_at" = case when ? then now() else "received_at" end, "closed_at" = case when ? then now() else "closed_at" end, "updated_at" = now() where "id" = ? returning *`,
      [supplierRef, input.to === "received", input.to === "closed", moved.id]
    )
    return toReturn(rows[0])
  }

  /**
   * B171-11 (DEC return-close-refund): received -> closed. A return that has
   * no linked refund gets one here, in the same transaction, through the
   * capped return refund (createRefundRequest_: the return's lines, the
   * shipping on the completing return, the order's other refunds, F1 room)
   * for the full cap, reason `customer_return`, idempotency key
   * `return_close:<return id>`. Either both the refund and the close commit
   * or neither does (never partial). A cap of zero (nothing of value came
   * back: units already refunded or worth nothing) closes refund-free. A
   * return that already has a refund follows advanceReturn's rule (the
   * refund must be settled). The order lock is taken before the return
   * row, as createRefundRequest_ does, so a double or concurrent close runs
   * one after another and the second finds the return closed (409
   * invalid_state, no second refund).
   */
  @InjectManager()
  async closeReturn(
    input: CloseReturnInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ return_request: ReturnRow; refund: RefundRow | null }> {
    return this.closeReturn_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async closeReturn_(
    input: CloseReturnInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ return_request: ReturnRow; refund: RefundRow | null }> {
    const x = check(closeReturnSchema, input)
    const sql = sharedContext.transactionManager as unknown as Sql
    const head = await sql.execute(
      `select "order_id" from "return_request" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [x.return_request_id, x.store_id]
    )
    if (!head[0]) throw notFound("return")
    await this.lockOrder(sql, head[0].order_id)
    let r = await this.lockReturn(sql, x.return_request_id, x.store_id)
    if (r.status !== "received")
      throw invalidState("only a received return can be closed")
    if (r.refund_request_id) {
      const returnRow = await this.advanceReturn_(
        {
          return_request_id: r.id,
          store_id: r.store_id,
          to: "closed",
          reason_code: x.reason_code,
          evidence_ref: x.evidence_ref ?? null,
          actor: x.actor,
        },
        sharedContext
      )
      return { return_request: returnRow, refund: null }
    }
    const cap = await this.returnCap(sql, r, x.return_value)
    let refund: RefundRow | null = null
    if (cap.max_minor > 0) {
      refund = (
        await this.createRefundRequest_(
          {
            store_id: r.store_id,
            order_id: r.order_id,
            payment: x.payment,
            amount_minor: cap.max_minor,
            currency: x.payment.currency,
            reason_code: "customer_return",
            return_request_id: r.id,
            return_value: x.return_value,
            idempotency_key: `return_close:${r.id}`,
            actor: x.actor,
          },
          sharedContext
        )
      ).refund
      r = await this.lockReturn(sql, r.id, r.store_id)
    }
    const moved = await this.moveReturn(
      sql,
      r,
      "closed",
      x.actor,
      x.reason_code,
      x.evidence_ref ?? null
    )
    const rows = await sql.execute(
      `update "return_request" set "closed_at" = now(), "updated_at" = now() where "id" = ? returning *`,
      [moved.id]
    )
    return { return_request: toReturn(rows[0]), refund }
  }

  /** B119-08 + B165-06 cap of a return-linked refund (see returnRefundCap). */
  private async returnCap(
    sql: Sql,
    r: ReturnRow,
    value: NonNullable<CreateRefundInput["return_value"]>
  ) {
    const earlier = await this.refundedReturnLines(sql, r)
    const cancelled = value.cancelled?.length
      ? (await this.hasCancelRefund(sql, r.order_id))
        ? value.cancelled
        : []
      : []
    return returnRefundCap({
      cancelled,
      other_refunds_minor: await this.committedMinor(sql, r.order_id, null),
      ordered: value.ordered,
      shipping_total_minor: value.shipping_total_minor,
      earlier,
      lines: r.lines,
    })
  }

  @InjectManager()
  async getReturn(
    return_request_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow & { transitions: TransitionRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "return_request" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [
        requireId(return_request_id, "return_request_id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (!rows[0]) throw notFound("return")
    const r = toReturn(rows[0])
    return {
      ...r,
      transitions: await this.transitionsOf(sql, "return_request", r.id),
    }
  }

  @InjectManager()
  async listReturns(
    filter: {
      store_id: string
      order_id?: string
      status?: ReturnStatus
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReturnRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(filter?.store_id, "store_id")]
    if (filter.order_id !== undefined) {
      where.push(`"order_id" = ?`)
      params.push(requireId(filter.order_id, "order_id"))
    }
    if (filter.status !== undefined) {
      if (!RETURN_REQUEST.states.includes(filter.status))
        throw new PostPurchaseError("invalid_request", 400, "status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const rows = await sql.execute(
      `select * from "return_request" where ${where.join(" and ")} order by "created_at" desc, "id" desc limit ? offset ?`,
      [
        ...params,
        page(filter.limit, 50, 200),
        page(filter.offset, 0, 1_000_000),
      ]
    )
    return rows.map(toReturn)
  }

  // ===== risk ========================================================================

  /** Stores a risk result; the same store, order, rule version and facts give the same row. */
  @InjectManager()
  async recordRiskAssessment(
    input: { store_id: string; result: RiskAssessmentResult; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ assessment: RiskRow; created: boolean }> {
    return this.recordRiskAssessment_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordRiskAssessment_(
    input: { store_id: string; result: RiskAssessmentResult; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ assessment: RiskRow; created: boolean }> {
    const actor = check(actorSchema, input.actor)
    const store_id = requireId(input.store_id, "store_id")
    const res = input.result
    if (res?.rule_version !== RISK_RULE_VERSION)
      throw new PostPurchaseError(
        "invalid_request",
        400,
        "result: unknown rule version"
      )
    const order_id = requireId(res.order_id, "order_id")
    const facts_hash = hashOf(res.facts)
    const key = `${store_id}:${order_id}:${res.rule_version}:${facts_hash}`
    const sql = sharedContext.transactionManager as unknown as Sql
    const inserted = await sql.execute(
      `insert into "risk_assessment" ("id", "store_id", "order_id", "rule_version", "score", "level", "decision", "reasons", "facts", "facts_hash", "idempotency_key", "assessed_by_type", "assessed_by_id", "assessed_at")
       values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, ?, ?, now())
       on conflict ("idempotency_key") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "pprisk"),
        store_id,
        order_id,
        res.rule_version,
        res.score,
        res.level,
        res.decision,
        JSON.stringify(res.reasons),
        JSON.stringify(res.facts),
        facts_hash,
        key,
        actor.type,
        actor.id,
      ]
    )
    if (inserted[0]) return { assessment: toRisk(inserted[0]), created: true }
    const rows = await sql.execute(
      `select * from "risk_assessment" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    return { assessment: toRisk(rows[0]), created: false }
  }

  @InjectManager()
  async linkRiskException(
    input: { assessment_id: string; store_id: string; exception_id: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RiskRow> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "risk_assessment" set "exception_id" = ?, "updated_at" = now() where "id" = ? and "store_id" = ? and "deleted_at" is null and ("exception_id" is null or "exception_id" = ?) returning *`,
      [
        requireId(input.exception_id, "exception_id"),
        requireId(input.assessment_id, "assessment_id"),
        requireId(input.store_id, "store_id"),
        input.exception_id,
      ]
    )
    if (!rows[0]) throw notFound("risk_assessment")
    return toRisk(rows[0])
  }

  @InjectManager()
  async listRiskResults(
    filter: {
      store_id: string
      order_id?: string
      limit?: number
      offset?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RiskRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [requireId(filter?.store_id, "store_id")]
    if (filter.order_id !== undefined) {
      where.push(`"order_id" = ?`)
      params.push(requireId(filter.order_id, "order_id"))
    }
    const rows = await sql.execute(
      `select * from "risk_assessment" where ${where.join(" and ")} order by "assessed_at" desc, "id" desc limit ? offset ?`,
      [
        ...params,
        page(filter.limit, 50, 200),
        page(filter.offset, 0, 1_000_000),
      ]
    )
    return rows.map(toRisk)
  }

  // ===== helpers =====================================================================

  private async dbNow(sql: Sql): Promise<Date> {
    const rows = await sql.execute(`select clock_timestamp() as "now"`)
    return new Date(rows[0].now)
  }

  /** Serialises every refund amount check of one order (transaction-scoped). */
  private async lockOrder(sql: Sql, order_id: string) {
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `post_purchase:refund:${order_id}`,
    ])
  }

  /**
   * B125-07: the customer was refunded for a supplier cancellation (a
   * committed `order_cancelled` refund exists), so supplier-cancelled units
   * count as refunded for the return cap.
   */
  private async hasCancelRefund(sql: Sql, order_id: string): Promise<boolean> {
    const rows = await sql.execute(
      `select 1 from "refund_request" where "order_id" = ? and "reason_code" = 'order_cancelled' and "status" in (${COMMITTED}) and "deleted_at" is null limit 1`,
      [order_id]
    )
    return rows.length > 0
  }

  private async committedMinor(
    sql: Sql,
    order_id: string,
    exclude_id: string | null
  ): Promise<number> {
    const rows = await sql.execute(
      `select coalesce(sum("amount_minor"), 0) as "total" from "refund_request" where "order_id" = ? and "status" in (${COMMITTED}) and "deleted_at" is null${exclude_id ? ` and "id" <> ?` : ""}`,
      exclude_id ? [order_id, exclude_id] : [order_id]
    )
    return int(rows[0]?.total ?? 0)
  }

  private async getRefundRow(
    sql: Sql,
    refund_request_id: unknown,
    store_id: unknown
  ): Promise<RefundRow> {
    const rows = await sql.execute(
      `select * from "refund_request" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [
        requireId(refund_request_id, "refund_request_id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (!rows[0]) throw notFound("refund")
    return toRefund(rows[0])
  }

  private async lockRefund(
    sql: Sql,
    refund_request_id: unknown,
    store_id: unknown
  ): Promise<RefundRow> {
    const rows = await sql.execute(
      `select * from "refund_request" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [
        requireId(refund_request_id, "refund_request_id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (!rows[0]) throw notFound("refund")
    return toRefund(rows[0])
  }

  /**
   * Lines of the order's other returns that already have a linked refund
   * (B119-08, IR-W2-109 M1/L1). Only those count as "earlier" for the cap:
   * a linked refund needs the return `received`, so these goods are back,
   * and the link is never removed, so the set only grows. Refunds are
   * created one at a time under the order lock, so successive refunds of
   * a line telescope to its total exactly and exactly one refund (the one
   * that makes every unit back and refunded) gets the shipping. A return
   * still pending (requested .. in_transit) can be rejected or cancelled,
   * so it no longer completes the order or shifts the line base.
   */
  private async refundedReturnLines(
    sql: Sql,
    r: { id: string; order_id: string; store_id: string }
  ): Promise<{ order_line_id: string; quantity: number }[][]> {
    const rows = await sql.execute(
      `select "lines" from "return_request" where "order_id" = ? and "store_id" = ? and "id" <> ? and "deleted_at" is null and "refund_request_id" is not null order by "created_at", "id"`,
      [r.order_id, r.store_id, r.id]
    )
    return rows.map((x: any) => json(x.lines))
  }

  private async lockReturn(
    sql: Sql,
    return_request_id: unknown,
    store_id: unknown
  ): Promise<ReturnRow> {
    const rows = await sql.execute(
      `select * from "return_request" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [
        requireId(return_request_id, "return_request_id"),
        requireId(store_id, "store_id"),
      ]
    )
    if (!rows[0]) throw notFound("return")
    return toReturn(rows[0])
  }

  private async moveRefund(
    sql: Sql,
    r: RefundRow,
    to: RefundStatus,
    actor: Actor,
    reason_code: string,
    evidence_ref: string | null = null
  ): Promise<RefundRow> {
    REFUND_REQUEST.assertTransition(r.status, to)
    if (REFUND_REQUEST.requiresAdmin(r.status, to)) requireAdmin(actor)
    const rows = await sql.execute(
      `update "refund_request" set "status" = ?, "updated_at" = now() where "id" = ? and "status" = ? returning *`,
      [to, r.id, r.status]
    )
    if (!rows[0]) throw invalidState("the refund changed; reload it")
    await this.addTransition(sql, {
      subject_type: "refund_request",
      subject_id: r.id,
      store_id: r.store_id,
      from: r.status,
      to,
      actor,
      reason_code,
      evidence_ref,
    })
    return toRefund(rows[0])
  }

  private async moveReturn(
    sql: Sql,
    r: ReturnRow,
    to: ReturnStatus,
    actor: Actor,
    reason_code: string,
    evidence_ref: string | null = null
  ): Promise<ReturnRow> {
    RETURN_REQUEST.assertTransition(r.status, to)
    const rows = await sql.execute(
      `update "return_request" set "status" = ?, "updated_at" = now() where "id" = ? and "status" = ? returning *`,
      [to, r.id, r.status]
    )
    if (!rows[0]) throw invalidState("the return changed; reload it")
    await this.addTransition(sql, {
      subject_type: "return_request",
      subject_id: r.id,
      store_id: r.store_id,
      from: r.status,
      to,
      actor,
      reason_code,
      evidence_ref,
    })
    return toReturn(rows[0])
  }

  private async addTransition(
    sql: Sql,
    t: {
      subject_type: "refund_request" | "return_request"
      subject_id: string
      store_id: string
      from: string | null
      to: string
      actor: Actor
      reason_code: string
      evidence_ref?: string | null
    }
  ) {
    await sql.execute(
      `insert into "post_purchase_transition" ("id", "subject_type", "subject_id", "store_id", "from_status", "to_status", "actor_type", "actor_id", "reason_code", "evidence_ref", "at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, clock_timestamp())`,
      [
        generateEntityId(undefined, "pptr"),
        t.subject_type,
        t.subject_id,
        t.store_id,
        t.from,
        t.to,
        t.actor.type,
        t.actor.id,
        t.reason_code.slice(0, 64),
        t.evidence_ref ?? null,
      ]
    )
  }

  private async transitionsOf(
    sql: Sql,
    subject_type: "refund_request" | "return_request",
    subject_id: string
  ): Promise<TransitionRow[]> {
    const rows = await sql.execute(
      `select * from "post_purchase_transition" where "subject_type" = ? and "subject_id" = ? and "deleted_at" is null order by "at" asc, "id" asc`,
      [subject_type, subject_id]
    )
    return rows.map(toTransition)
  }
}

function page(v: unknown, fallback: number, max: number): number {
  const n = Number(v ?? fallback)
  return Number.isInteger(n) && n >= 0 && n <= max ? n : fallback
}

export default PostPurchaseModuleService
