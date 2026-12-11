import { z } from "@medusajs/framework/zod"

/**
 * Deterministic order risk screening (commerce-operations.md 4.8, DRAFT wave 2;
 * brief AG-009-03 item 1). Pure: no I/O, no AI, no randomness.
 *
 * Only four behavioural signals are used: billing/shipping country mismatch,
 * order velocity, high order value and repeated failed payment attempts. The
 * facts schema is strict, so no other attribute (and never a sensitive
 * characteristic such as name, gender, age, nationality, ethnicity, religion
 * or health) can reach the rules. Unknown facts are reported as reasons, never
 * guessed. A `risk_review` decision only routes the order to a human; it never
 * cancels or refuses anything on its own.
 */
export const RISK_RULE_VERSION = "risk-v1"

export const RISK_REASON_CODES = [
  "address_mismatch",
  "velocity_exceeded",
  "high_value",
  "repeated_failed_payments",
  "billing_country_unknown",
  "shipping_country_unknown",
  "velocity_unknown",
  "failed_payments_unknown",
  "high_value_threshold_unknown",
] as const
export type RiskReasonCode = (typeof RISK_REASON_CODES)[number]

export type RiskLevel = "low" | "medium" | "high"
export type RiskDecision = "pass" | "risk_review"

const country = z
  .string()
  .regex(/^[A-Za-z]{2}$/)
  .transform((c) => c.toUpperCase())
  .nullable()
const count = z.number().int().min(0).max(1_000_000).nullable()

/** Facts the rules accept, and nothing else (strict). */
export const riskFactsSchema = z.strictObject({
  order_id: z.string().min(1).max(128),
  order_total_minor: z
    .number()
    .int()
    .min(0)
    .refine(Number.isSafeInteger, "must be a safe integer"),
  currency: z.string().regex(/^[a-z]{3}$/),
  billing_country: country,
  shipping_country: country,
  /** Orders by the same buyer within the velocity window, this one included. */
  orders_in_window: count,
  /** Failed or cancelled payment attempts on this order. */
  failed_payment_attempts: count,
})
export type RiskFacts = z.input<typeof riskFactsSchema>
type CheckedFacts = z.output<typeof riskFactsSchema>

export const riskRulesSchema = z.strictObject({
  /** Order total at or above which `high_value` fires, per currency. */
  high_value_minor: z.record(
    z.string().regex(/^[a-z]{3}$/),
    z.number().int().positive().refine(Number.isSafeInteger)
  ),
  /** More orders than this in the window fires `velocity_exceeded`. */
  velocity_max_orders: z.number().int().min(1).max(1000),
  /** This many failed attempts or more fires `repeated_failed_payments`. */
  failed_payments_max: z.number().int().min(1).max(1000),
  /** Score at or above which the order goes to `risk_review`. */
  review_score: z.number().int().min(1).max(100),
})
export type RiskRules = z.infer<typeof riskRulesSchema>

export const DEFAULT_RISK_RULES: RiskRules = {
  high_value_minor: { eur: 50_000 },
  velocity_max_orders: 3,
  failed_payments_max: 3,
  review_score: 50,
}

/** Weight per signal; a `high` signal sends the order to review on its own. */
export const RISK_SIGNALS: Record<
  RiskReasonCode,
  { weight: number; severity: "info" | "medium" | "high" }
> = {
  address_mismatch: { weight: 30, severity: "medium" },
  velocity_exceeded: { weight: 40, severity: "high" },
  high_value: { weight: 30, severity: "medium" },
  repeated_failed_payments: { weight: 40, severity: "high" },
  billing_country_unknown: { weight: 0, severity: "info" },
  shipping_country_unknown: { weight: 0, severity: "info" },
  velocity_unknown: { weight: 0, severity: "info" },
  failed_payments_unknown: { weight: 0, severity: "info" },
  high_value_threshold_unknown: { weight: 0, severity: "info" },
}

export type RiskAssessmentResult = {
  rule_version: typeof RISK_RULE_VERSION
  order_id: string
  score: number
  level: RiskLevel
  decision: RiskDecision
  /** Sorted, unique reason codes (signals first by weight, then unknowns). */
  reasons: RiskReasonCode[]
  /** The checked facts the result was computed from (no personal data). */
  facts: CheckedFacts
}

export class RiskInputError extends Error {
  readonly code = "invalid_request"
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = "RiskInputError"
  }
}

function check<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value)
  if (r.success) return r.data
  const issue = r.error.issues[0]
  throw new RiskInputError(
    `${what}.${issue.path.join(".") || "root"}: ${issue.message}`.slice(0, 200)
  )
}

export function assessOrderRisk(
  facts: RiskFacts,
  rules: RiskRules = DEFAULT_RISK_RULES
): RiskAssessmentResult {
  const f = check(riskFactsSchema, facts, "facts")
  const r = check(riskRulesSchema, rules, "rules")
  const reasons: RiskReasonCode[] = []

  if (f.billing_country === null) reasons.push("billing_country_unknown")
  if (f.shipping_country === null) reasons.push("shipping_country_unknown")
  if (
    f.billing_country !== null &&
    f.shipping_country !== null &&
    f.billing_country !== f.shipping_country
  )
    reasons.push("address_mismatch")

  if (f.orders_in_window === null) reasons.push("velocity_unknown")
  else if (f.orders_in_window > r.velocity_max_orders)
    reasons.push("velocity_exceeded")

  const threshold = Object.prototype.hasOwnProperty.call(
    r.high_value_minor,
    f.currency
  )
    ? r.high_value_minor[f.currency]
    : undefined
  if (threshold === undefined) reasons.push("high_value_threshold_unknown")
  else if (f.order_total_minor >= threshold) reasons.push("high_value")

  if (f.failed_payment_attempts === null)
    reasons.push("failed_payments_unknown")
  else if (f.failed_payment_attempts >= r.failed_payments_max)
    reasons.push("repeated_failed_payments")

  const score = Math.min(
    100,
    reasons.reduce((s, c) => s + RISK_SIGNALS[c].weight, 0)
  )
  const anyHigh = reasons.some((c) => RISK_SIGNALS[c].severity === "high")
  const decision: RiskDecision =
    anyHigh || score >= r.review_score ? "risk_review" : "pass"
  const level: RiskLevel =
    anyHigh || score >= 70 ? "high" : score >= 30 ? "medium" : "low"
  const order = RISK_REASON_CODES as readonly string[]
  reasons.sort(
    (a, b) =>
      RISK_SIGNALS[b].weight - RISK_SIGNALS[a].weight ||
      order.indexOf(a) - order.indexOf(b)
  )
  return {
    rule_version: RISK_RULE_VERSION,
    order_id: f.order_id,
    score,
    level,
    decision,
    reasons,
    facts: f,
  }
}
