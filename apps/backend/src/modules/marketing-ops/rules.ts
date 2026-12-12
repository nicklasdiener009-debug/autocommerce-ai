import { z } from "@medusajs/framework/zod"
import { CAMPAIGN_STATES } from "../../lib/marketing-channels/states"
import { SUBJECT_KEY } from "../../lib/marketing-ops/consent"
import {
  CAMPAIGN_CHANNELS,
  CONSENT_PURPOSES,
  PLAN_MARKETS,
  PLAN_OBJECTIVES,
  SUPPRESSION_REASONS,
} from "../../lib/marketing-ops/types"
import { invalid } from "./errors"

/** Input checks of the marketing_ops service (the routes check again with their own schemas). */

export const ID = /^[A-Za-z0-9_-]{1,128}$/
const id = z.string().regex(ID)
const key = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_:.-]+$/)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const currency = z.string().regex(/^[a-z]{3}$/)
/** Daily budgets up to 10,000,000.00 in minor units (integer column). */
export const MAX_DAILY_MINOR = 1_000_000_000
/** Largest value of a Postgres `integer` column (amount columns of this module are int4). */
export const MAX_INT4 = 2_147_483_647
const minor = z.number().int().min(0).max(MAX_DAILY_MINOR)

export const actorSchema = z.strictObject({
  type: z.enum(["admin", "system", "agent"]),
  id: z.string().min(1).max(200),
})
export type Actor = z.infer<typeof actorSchema>

/**
 * Consent steps also know the person themself (SEC-0915-21): `customer` is
 * the only actor that may confirm a double opt-in, and only the storefront
 * confirmation link route builds it. Every other method keeps `actorSchema`.
 */
export const consentActorSchema = z.strictObject({
  type: z.enum(["admin", "system", "agent", "customer"]),
  id: z.string().min(1).max(200),
})
export type ConsentActor = z.infer<typeof consentActorSchema>
export const CUSTOMER_RECORDED_BY = "customer:"

export const planInput = z.strictObject({
  product_id: id,
  link_id: id,
  variant_id: id,
  market: z.enum(PLAN_MARKETS),
  objective: z.enum(PLAN_OBJECTIVES),
  channels: z.array(z.enum(CAMPAIGN_CHANNELS)).min(1).max(4),
  economics: z.record(z.string(), z.unknown()),
  validation_run_id: id,
  idempotency_key: key,
})
export type PlanInput = z.infer<typeof planInput>

const factValue = z.union([z.string().max(500), z.number().int(), z.boolean()])
export const creativeInput = z.strictObject({
  plan_id: id,
  channel: z.enum(CAMPAIGN_CHANNELS),
  locale: z.enum(["nl-NL", "de-DE", "en-GB"]),
  headline: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(2000),
  claims: z
    .array(
      z.strictObject({
        key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        value: factValue,
      })
    )
    .max(20),
  origin: z.enum(["human", "ai_suggested"]),
  source_facts: z.record(z.string(), factValue),
  facts_hash: z.string().regex(/^[0-9a-f]{64}$/),
  check: z.record(z.string(), z.unknown()),
})
export type CreativeInput = z.infer<typeof creativeInput>

export const campaignInput = z.strictObject({
  plan_id: id,
  channel: z.enum(CAMPAIGN_CHANNELS),
  name: z.string().trim().min(1).max(200),
  daily_minor: minor,
  currency,
  start_day: day,
  end_day: day,
  creative_ids: z.array(id).min(1).max(10),
  adapter_id: z.string().min(1).max(64),
  idempotency_key: key,
})
export type CampaignInput = z.infer<typeof campaignInput>

export const subjectKeySchema = z.string().regex(SUBJECT_KEY)
export const purposeSchema = z.enum(CONSENT_PURPOSES)
export const suppressionReason = z.enum(SUPPRESSION_REASONS)
export const campaignStatus = z.enum(CAMPAIGN_STATES)

export const aggregateInput = z.strictObject({
  campaign_id: id,
  channel: z.string().min(1).max(32),
  period_from: day,
  period_to: day,
  conversions: z.number().int().min(0).max(10_000_000),
  value_minor: z.number().int().min(0).max(MAX_INT4),
  currency,
  kind: z.enum(["mock", "live"]),
  idempotency_key: key,
  observed_at: z.date(),
})
export type AggregateInput = z.infer<typeof aggregateInput>

export const claimInput = z.strictObject({
  campaign_id: id,
  channel: z.string().min(1).max(32),
  order_id: id,
  value_minor: z.number().int().min(0).max(MAX_INT4),
  currency,
  kind: z.enum(["mock", "live"]),
  observed_at: z.date(),
})
export type ClaimInput = z.infer<typeof claimInput>

export function check<T>(
  schema: z.ZodType<T>,
  value: unknown,
  what: string
): T {
  const r = schema.safeParse(value)
  if (!r.success) {
    const issue = r.error.issues[0]
    throw invalid(
      `${what}: ${issue.path.join(".") || "value"} ${issue.message}`.slice(
        0,
        300
      )
    )
  }
  return r.data
}

export function requireId(value: unknown, what: string): string {
  if (typeof value !== "string" || !ID.test(value)) {
    throw invalid(`${what} is invalid`)
  }
  return value
}

export const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
