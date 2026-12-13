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
/** risk-v2 (B135-03): new-customer high value and card-fingerprint velocity. */
export const RISK_RULE_VERSION = "risk-v2"

export const RISK_REASON_CODES = [
  "address_mismatch",
  "velocity_exceeded",
  "high_value",
  "repeated_failed_payments",
  "new_customer_high_value",
  "card_velocity_exceeded",
  "billing_country_unknown",
  "shipping_country_unknown",
  "velocity_unknown",
  "failed_payments_unknown",
  "high_value_threshold_unknown",
  "customer_history_unknown",
  "card_velocity_unknown",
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
  /**
   * B135-03. Earlier orders by the same buyer in the store (any time), so 0
   * means a new customer. Omitted = rule not evaluated; null = unknown.
   */
  previous_orders: count.optional(),
  /**
   * SHA-256 (hex) of the card fingerprint Stripe reports for the payment;
   * never the fingerprint itself, never card data. Null when unknown.
   */
  card_fingerprint_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional(),
  /** Orders paid with the same card hash in the velocity window, this one included. */
  card_orders_in_window: count.optional(),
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
  /**
   * B135-03: a new customer's order at or above this total (per currency)
   * fires `new_customer_high_value` (high: always review). Default eur 15000.
   */
  new_customer_high_value_minor: z
    .record(
      z.string().regex(/^[a-z]{3}$/),
      z.number().int().positive().refine(Number.isSafeInteger)
    )
    .optional(),
  /** More orders than this with one card in the window fires `card_velocity_exceeded`. Default 3. */
  card_velocity_max_orders: z.number().int().min(1).max(1000).optional(),
})
export type RiskRules = z.infer<typeof riskRulesSchema>

export const DEFAULT_RISK_RULES: RiskRules = {
  high_value_minor: { eur: 50_000 },
  velocity_max_orders: 3,
  failed_payments_max: 3,
  review_score: 50,
}

export const DEFAULT_NEW_CUSTOMER_HIGH_VALUE_MINOR: Record<string, number> = {
  eur: 15_000,
}
export const DEFAULT_CARD_VELOCITY_MAX_ORDERS = 3

/** Weight per signal; a `high` signal sends the order to review on its own. */
export const RISK_SIGNALS: Record<
  RiskReasonCode,
  { weight: number; severity: "info" | "medium" | "high" }
> = {
  address_mismatch: { weight: 30, severity: "medium" },
  velocity_exceeded: { weight: 40, severity: "high" },
  high_value: { weight: 30, severity: "medium" },
  repeated_failed_payments: { weight: 40, severity: "high" },
  new_customer_high_value: { weight: 50, severity: "high" },
  card_velocity_exceeded: { weight: 40, severity: "high" },
  billing_country_unknown: { weight: 0, severity: "info" },
  shipping_country_unknown: { weight: 0, severity: "info" },
  velocity_unknown: { weight: 0, severity: "info" },
  failed_payments_unknown: { weight: 0, severity: "info" },
  high_value_threshold_unknown: { weight: 0, severity: "info" },
  customer_history_unknown: { weight: 0, severity: "info" },
  card_velocity_unknown: { weight: 0, severity: "info" },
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

  if (f.previous_orders !== undefined) {
    const nc =
      r.new_customer_high_value_minor ?? DEFAULT_NEW_CUSTOMER_HIGH_VALUE_MINOR
    const ncThreshold = Object.prototype.hasOwnProperty.call(nc, f.currency)
      ? nc[f.currency]
      : undefined
    if (f.previous_orders === null) reasons.push("customer_history_unknown")
    else if (
      f.previous_orders === 0 &&
      ncThreshold !== undefined &&
      f.order_total_minor >= ncThreshold
    )
      reasons.push("new_customer_high_value")
  }
  if (f.card_orders_in_window !== undefined) {
    if (f.card_orders_in_window === null) reasons.push("card_velocity_unknown")
    else if (
      f.card_orders_in_window >
      (r.card_velocity_max_orders ?? DEFAULT_CARD_VELOCITY_MAX_ORDERS)
    )
      reasons.push("card_velocity_exceeded")
  }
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
