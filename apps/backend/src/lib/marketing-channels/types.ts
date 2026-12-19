import { z } from "@medusajs/framework/zod"
import type {
  AuthorizeRequest,
  Authorization,
  GovernedAction,
} from "../ops/governance-port"
import { notSent, ChannelError } from "./errors"

/**
 * Marketing channel adapter framework (commerce-operations.md section 8.1,
 * frozen v1). Only mock adapters exist in this programme: no adapter here can
 * reach a provider, spend money or claim to be live.
 */

export const CHANNELS = [
  "google_ads",
  "meta_ads",
  "tiktok_ads",
  "email",
  "organic_social",
  "product_feed",
  "search_console",
] as const
export type Channel = (typeof CHANNELS)[number]

export const CAPABILITIES = [
  "create_campaign",
  "update_budget",
  "pause",
  "resume",
  "get_status",
  "get_spend",
  "get_conversions",
  "upload_feed",
] as const
export type Capability = (typeof CAPABILITIES)[number]
export type Capabilities = Record<Capability, boolean>

export type AdapterKind = "live" | "mock"

/**
 * The governed action each spending or publishing capability must be
 * authorised for. `campaign.activate` is in the wave 1 catalogue (section 6.7);
 * a feed upload publishes product data outside, so it is bound to
 * `publication.publish` (interpretation, reported to the lead).
 * `pause` and the reads are not governed: pausing reduces spend and must work
 * as an emergency stop even while governance denies everything.
 */
export const GOVERNED_ACTION_BY_CAPABILITY = {
  create_campaign: "campaign.activate",
  update_budget: "campaign.activate",
  resume: "campaign.activate",
  upload_feed: "publication.publish",
} as const satisfies Partial<Record<Capability, GovernedAction>>
export type GovernedCapability = keyof typeof GOVERNED_ACTION_BY_CAPABILITY

/**
 * An authorisation together with the request it answered, so the adapter can
 * check the authorisation was given for this exact call.
 *
 * This is defence in depth only (commerce-operations.md 6.1, v1.1): the real
 * gate is the governed call itself, made by the route, workflow step or job
 * immediately before it calls the adapter, which then calls `confirm`.
 */
export type GovernedCall = {
  authorization: Authorization
  request: AuthorizeRequest
}

export type Budget = {
  /** Daily budget in integer minor units. */
  daily_minor: number
  currency: string
}

export type CampaignSpec = {
  campaign_id: string
  store_id: string
  market: string
  name: string
  budget: Budget
  /** Stable key, see `campaignIdempotencyKey` in states.ts. */
  idempotency_key: string
}

export type CampaignRef = { external_campaign_ref: string }

export const PROVIDER_CAMPAIGN_STATUSES = [
  "active",
  "paused",
  "ended",
  "rejected_by_policy",
] as const
export type ProviderCampaignStatus = (typeof PROVIDER_CAMPAIGN_STATUSES)[number]

export type CampaignAck = {
  external_campaign_ref: string
  status: ProviderCampaignStatus
  kind: AdapterKind
  /** True when the provider recognised the idempotency key and created nothing new. */
  deduplicated: boolean
}

export type CampaignSnapshot = {
  external_campaign_ref: string
  idempotency_key: string
  status: ProviderCampaignStatus
  budget: Budget
  observed_at: string
  kind: AdapterKind
}

export type SpendDay = {
  day: string // YYYY-MM-DD
  amount_minor: number
  currency: string
  /** `pending` while the provider may still revise the day (reporting delay). */
  label: "actual" | "pending"
}

export type SpendReport = {
  external_campaign_ref: string
  days: SpendDay[]
  total_minor: number
  currency: string
  /** False while any day in the range is still pending or not yet reported. */
  complete: boolean
  kind: AdapterKind
}

export type ConversionReport = {
  external_campaign_ref: string
  /** Provider-reported; never internally verified, never causal (section 8.3). */
  conversions: number
  value_minor: number
  currency: string
  source: "provider_reported"
  kind: AdapterKind
}

export type FeedItem = {
  variant_id: string
  title: string
  price_minor: number
  currency: string
  url: string
}

export type FeedUpload = {
  feed_id: string
  store_id: string
  market: string
  items: FeedItem[]
  idempotency_key: string
}

export type FeedAck = {
  feed_id: string
  accepted_items: number
  rejected_items: number
  kind: AdapterKind
  deduplicated: boolean
}

export type DateRange = { from: string; to: string } // inclusive YYYY-MM-DD

export interface MarketingChannelAdapter {
  readonly id: string
  readonly channel: Channel
  readonly kind: AdapterKind
  readonly capabilities: Capabilities
  createCampaign(spec: CampaignSpec, gov: GovernedCall): Promise<CampaignAck>
  updateBudget(
    ref: CampaignRef & { campaign_id: string; idempotency_key: string },
    budget: Budget,
    gov: GovernedCall
  ): Promise<CampaignSnapshot>
  pause(ref: CampaignRef): Promise<CampaignSnapshot>
  resume(
    ref: CampaignRef & { campaign_id: string; idempotency_key: string },
    gov: GovernedCall
  ): Promise<CampaignSnapshot>
  getStatus(ref: CampaignRef): Promise<CampaignSnapshot>
  /** Reconciliation lookup; part of `get_status`. Null = the provider has no such key. */
  findCampaign(ref: {
    idempotency_key: string
  }): Promise<CampaignSnapshot | null>
  getSpend(ref: CampaignRef, range: DateRange): Promise<SpendReport>
  getConversions(ref: CampaignRef, range: DateRange): Promise<ConversionReport>
  uploadFeed(feed: FeedUpload, gov: GovernedCall): Promise<FeedAck>
}

// ---------------------------------------------------------------------------
// Provider response schemas. Every provider answer is untrusted data and is
// parsed here before use; a mismatch is `invalid_response`.

const minor = z.number().int().refine(Number.isSafeInteger)
const nonNegMinor = minor.refine((n) => n >= 0)
const currency = z.string().regex(/^[a-z]{3}$/)
export const calendarDaySchema = z.iso.date()
const ref = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_:.-]+$/)

export const providerCampaignSchema = z.strictObject({
  external_campaign_ref: ref,
  idempotency_key: z.string().min(1).max(200),
  status: z.enum(PROVIDER_CAMPAIGN_STATUSES),
  daily_budget_minor: nonNegMinor,
  currency,
  observed_at: z.iso.datetime(),
})

export const providerCreateSchema = z.strictObject({
  external_campaign_ref: ref,
  status: z.enum(PROVIDER_CAMPAIGN_STATUSES),
  deduplicated: z.boolean(),
})

export const providerSpendSchema = z.strictObject({
  external_campaign_ref: ref,
  currency,
  days: z.array(
    z.strictObject({
      day: calendarDaySchema,
      amount_minor: nonNegMinor,
      final: z.boolean(),
    })
  ),
})

export const providerConversionsSchema = z.strictObject({
  external_campaign_ref: ref,
  conversions: z.number().int().min(0),
  value_minor: nonNegMinor,
  currency,
})

export const providerFeedSchema = z.strictObject({
  feed_id: z.string().min(1).max(128),
  accepted_items: z.number().int().min(0),
  rejected_items: z.number().int().min(0),
  deduplicated: z.boolean(),
})

/** Parse an untrusted provider answer or fail with `invalid_response`. */
export function parseProvider<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new ChannelError(
      "invalid_response",
      "invalid_response",
      false,
      "provider response did not match the schema"
    )
  }
  return parsed.data
}

// ---------------------------------------------------------------------------
// Request validation and governance binding (run before anything is sent).

export const budgetSchema = z.strictObject({
  daily_minor: nonNegMinor,
  currency,
})

export const campaignSpecSchema = z.strictObject({
  campaign_id: z.string().min(1).max(128),
  store_id: z.string().min(1).max(128),
  market: z.string().min(2).max(16),
  name: z.string().trim().min(1).max(200),
  budget: budgetSchema,
  idempotency_key: z.string().min(1).max(200),
})

export const feedUploadSchema = z.strictObject({
  feed_id: z.string().min(1).max(128),
  store_id: z.string().min(1).max(128),
  market: z.string().min(2).max(16),
  idempotency_key: z.string().min(1).max(200),
  items: z
    .array(
      z.strictObject({
        variant_id: z.string().min(1).max(128),
        title: z.string().trim().min(1).max(300),
        price_minor: nonNegMinor,
        currency,
        url: z.url({ protocol: /^https$/ }),
      })
    )
    .max(10000),
})

export function validateRequest<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw notSent("invalid_request", "request did not match the schema")
  }
  return parsed.data
}

export type GovernanceBinding = {
  capability: GovernedCapability
  resource_id: string
  idempotency_key: string
  store_id: string
  /** The adapter's kind: a mock adapter accepts only `effect_mode: "simulation"`, a live one only `"live"`. */
  adapter_kind: AdapterKind
  /** Amount the call can spend; the authorisation must cover at least this. */
  amount_minor?: number
  currency?: string
}

/**
 * Refuses anything but an `allow` given for exactly this call. Throws a
 * `definitely_not_sent` error, so a refusal can never be mistaken for a send.
 */
export function assertGoverned(
  gov: GovernedCall,
  binding: GovernanceBinding
): void {
  const { authorization, request } = gov
  if (authorization.decision === "require_approval") {
    throw notSent("approval_required", "governance requires approval")
  }
  if (authorization.decision !== "allow") {
    throw notSent("governance_denied", "governance did not allow this action")
  }
  const expected = GOVERNED_ACTION_BY_CAPABILITY[binding.capability]
  const mismatch =
    request.action !== expected ||
    !governanceKeyMatches(request.idempotency_key, binding.idempotency_key) ||
    request.resource.id !== binding.resource_id ||
    request.store_id !== binding.store_id ||
    request.effect_mode !==
      (binding.adapter_kind === "mock" ? "simulation" : "live")
  if (mismatch) {
    throw notSent(
      "authorization_mismatch",
      "authorisation was given for a different call"
    )
  }
  if (binding.amount_minor !== undefined) {
    if (
      request.amount_minor === undefined ||
      request.currency !== binding.currency ||
      request.amount_minor < binding.amount_minor
    ) {
      throw notSent(
        "authorization_mismatch",
        "authorised amount does not cover this call"
      )
    }
  }
}

/** The governance key is the provider key itself or one attempt of it (`<key>:attempt:<n>`). */
export function governanceKeyMatches(
  governanceKey: string,
  providerKey: string
): boolean {
  if (governanceKey === providerKey) {
    return true
  }
  const prefix = `${providerKey}:attempt:`
  return (
    governanceKey.startsWith(prefix) &&
    /^[1-9]\d*$/.test(governanceKey.slice(prefix.length))
  )
}

export function assertCapability(
  adapter: { capabilities: Capabilities },
  cap: Capability
): void {
  if (!adapter.capabilities[cap]) {
    throw notSent(
      "capability_unsupported",
      `capability ${cap} is not supported`
    )
  }
}
