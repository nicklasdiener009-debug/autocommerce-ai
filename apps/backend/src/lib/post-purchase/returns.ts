import { z } from "@medusajs/framework/zod"
import { PostPurchaseError } from "./errors"

/**
 * Commercial return policy (commerce-operations.md 4.8; brief AG-009-03
 * item 2). Pure.
 *
 * LEGAL RIGHTS ARE NOT DECIDED BY CODE. This policy describes the shop's
 * commercial promise only (for example a 30-day return window). Statutory
 * rights, such as the EU right of withdrawal, can give a customer more than
 * the policy; the code therefore never rejects a return on its own. A return
 * outside the policy is recommended for human review, and only an admin
 * user rejects. The policy and its texts need owner or adviser approval
 * before production (contract 4.8).
 */
export const RETURN_REASON_CODES = [
  "changed_mind",
  "damaged",
  "defective",
  "wrong_item",
  "not_as_described",
  "late_delivery",
  "other",
] as const
export type ReturnReasonCode = (typeof RETURN_REASON_CODES)[number]

export const returnPolicySchema = z.strictObject({
  /** Days after delivery the shop accepts a return commercially. */
  window_days: z.number().int().min(0).max(365),
  /** Reasons accepted under the commercial policy. */
  accepted_reasons: z.array(z.enum(RETURN_REASON_CODES)).min(1),
  /** Whether the goods must go back to the supplier (dropshipping). */
  supplier_return_required: z.boolean(),
  /** What the supplier needs before it accepts a return. */
  supplier_requirements: z.strictObject({
    rma_required: z.boolean(),
    ship_to_supplier: z.boolean(),
    photo_evidence: z.boolean(),
  }),
})
export type ReturnPolicy = z.infer<typeof returnPolicySchema>

export const DEFAULT_RETURN_POLICY: ReturnPolicy = {
  window_days: 14,
  accepted_reasons: [...RETURN_REASON_CODES],
  supplier_return_required: true,
  supplier_requirements: {
    rma_required: true,
    ship_to_supplier: true,
    photo_evidence: false,
  },
}

/** Policies keyed `<store_id>:<market>` (market lower-case), with `*` as a wildcard for either part. */
export type ReturnPolicyTable = Record<string, ReturnPolicy>

const keySchema = z.string().regex(/^([A-Za-z0-9_-]{1,128}|\*):([a-z]{2}|\*)$/)
export const returnPolicyTableSchema = z.record(keySchema, returnPolicySchema)

/**
 * Reads `POST_PURCHASE_RETURN_POLICIES` (JSON object of policies). An
 * invalid value is refused loudly instead of falling back silently.
 */
export function returnPoliciesFromEnv(
  env: Record<string, string | undefined> = process.env
): ReturnPolicyTable {
  const raw = env.POST_PURCHASE_RETURN_POLICIES
  if (raw === undefined || raw.trim() === "") return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new PostPurchaseError(
      "return_policy_invalid",
      409,
      "POST_PURCHASE_RETURN_POLICIES is not valid JSON"
    )
  }
  const r = returnPolicyTableSchema.safeParse(parsed)
  if (!r.success)
    throw new PostPurchaseError(
      "return_policy_invalid",
      409,
      "POST_PURCHASE_RETURN_POLICIES does not match the policy schema"
    )
  return r.data
}

/** Most specific policy: store+market, store, market, global, then the default. */
export function resolveReturnPolicy(
  table: ReturnPolicyTable,
  store_id: string,
  market: string | null
): { policy: ReturnPolicy; source: string } {
  const m = market ? market.toLowerCase() : null
  const keys = [
    ...(m ? [`${store_id}:${m}`] : []),
    `${store_id}:*`,
    ...(m ? [`*:${m}`] : []),
    "*:*",
  ]
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(table, k))
      return { policy: table[k], source: k }
  }
  return { policy: DEFAULT_RETURN_POLICY, source: "default" }
}

export type ReturnEvaluation = {
  within_policy: boolean
  /** Why the return is outside the commercial policy (empty when within). */
  reasons: ("outside_window" | "delivery_unknown" | "reason_not_accepted")[]
  /** Never "reject": code does not decide legal rights. */
  recommendation: "authorise" | "review"
  legal_rights: "not_decided_by_code"
  supplier_return_required: boolean
}

const DAY_MS = 86_400_000

export function evaluateReturn(
  policy: ReturnPolicy,
  facts: { delivered_at: Date | null; now: Date; reason_code: ReturnReasonCode }
): ReturnEvaluation {
  const reasons: ReturnEvaluation["reasons"] = []
  if (!facts.delivered_at) reasons.push("delivery_unknown")
  else if (
    facts.now.getTime() - facts.delivered_at.getTime() >
    policy.window_days * DAY_MS
  )
    reasons.push("outside_window")
  if (!policy.accepted_reasons.includes(facts.reason_code))
    reasons.push("reason_not_accepted")
  return {
    within_policy: reasons.length === 0,
    reasons,
    recommendation: reasons.length === 0 ? "authorise" : "review",
    legal_rights: "not_decided_by_code",
    supplier_return_required: policy.supplier_return_required,
  }
}
