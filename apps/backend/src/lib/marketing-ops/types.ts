import type { Channel } from "../marketing-channels/types"

/**
 * Marketing operations shared types (commerce-operations.md section 8.3,
 * DRAFT; brief AG-013-02). Pure: no storage, no provider, no clock.
 *
 * Everything in this programme is simulated: campaigns run on the mock
 * adapters of `src/lib/marketing-channels`, e-mail sends are mock only, and
 * every stored record carries `kind: "simulation"` (contract principle 3).
 */

export const MARKETING_OPS_SOURCE = "marketing_ops"

/** Rule version stamped on plans, attribution summaries and proposals. */
export const MARKETING_RULES_VERSION = "marketing-ops-v1"

/** Records produced by this package in this programme are always simulated. */
export const RECORD_KIND = "simulation" as const
export type RecordKind = typeof RECORD_KIND

/** Channels a campaign may use (mock adapters only; `search_console` and `organic_social` have no mock). */
export const CAMPAIGN_CHANNELS = [
  "google_ads",
  "meta_ads",
  "tiktok_ads",
  "email",
] as const satisfies readonly Channel[]
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number]

/** Markets that have validation results (product-lifecycle.md 7.1). */
export const PLAN_MARKETS = ["nl", "de"] as const
export type PlanMarket = (typeof PLAN_MARKETS)[number]

/** Both validation markets price in euro (validation VAT tables). */
export const MARKET_CURRENCY: Readonly<Record<PlanMarket, string>> = {
  nl: "eur",
  de: "eur",
}

export const PLAN_OBJECTIVES = ["awareness", "traffic", "sales"] as const
export type PlanObjective = (typeof PLAN_OBJECTIVES)[number]

export const PLAN_STATUSES = ["draft", "approved", "retired"] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]

/**
 * Purposes of marketing consent. Transactional notices (order confirmation,
 * shipping updates) are not a marketing purpose and never need or create a
 * marketing consent record (8.3).
 */
export const CONSENT_PURPOSES = ["marketing_email"] as const
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number]

export const CONSENT_STATUSES = ["pending", "confirmed", "withdrawn"] as const
export type ConsentStatus = (typeof CONSENT_STATUSES)[number]

/**
 * Where a consent event came from. There is deliberately no `order` or
 * `checkout` source: an order is never consent (8.3).
 */
export const CONSENT_SOURCES = [
  "signup_form",
  "double_opt_in_confirmation",
  "unsubscribe_link",
  "admin_withdrawal",
] as const
export type ConsentSource = (typeof CONSENT_SOURCES)[number]

/** Sources that are refused outright, so a caller cannot sneak an order in as consent. */
export const NOT_CONSENT_SOURCES = [
  "order",
  "checkout",
  "purchase",
  "transactional",
  "account_creation",
  "prechecked_box",
] as const

export const SUPPRESSION_REASONS = [
  "unsubscribed",
  "hard_bounce",
  "complaint",
  "admin",
  "legal_request",
] as const
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number]

export const CREATIVE_STATUSES = [
  "draft",
  "checked",
  "approved",
  "rejected",
] as const
export type CreativeStatus = (typeof CREATIVE_STATUSES)[number]

/** Value labels (contract 2.5). */
export type ValueLabel =
  | "actual"
  | "estimated"
  | "pending"
  | "incomplete"
  | "simulated"
  | "unknown"
