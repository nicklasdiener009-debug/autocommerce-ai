import { ChannelError, notSent } from "./errors"
import {
  assertCapability,
  assertGoverned,
  calendarDaySchema,
  campaignSpecSchema,
  budgetSchema,
  feedUploadSchema,
  parseProvider,
  providerCampaignSchema,
  providerConversionsSchema,
  providerCreateSchema,
  providerFeedSchema,
  providerSpendSchema,
  validateRequest,
  type Budget,
  type CampaignAck,
  type CampaignRef,
  type CampaignSnapshot,
  type CampaignSpec,
  type Capabilities,
  type Channel,
  type ConversionReport,
  type DateRange,
  type FeedAck,
  type FeedUpload,
  type GovernedCall,
  type MarketingChannelAdapter,
  type ProviderCampaignStatus,
  type SpendReport,
} from "./types"

/**
 * Deterministic, scriptable mock adapters (commerce-operations.md 8.1).
 * Everything happens in memory: nothing leaves the process, nothing is spent,
 * and every result is stamped `kind: "mock"`. Provider answers are built as
 * untrusted raw objects and parsed with the same zod schemas a live adapter
 * would use, so `invalid_response` is a real code path.
 */

export const MOCK_CHANNELS = [
  "google_ads",
  "meta_ads",
  "tiktok_ads",
  "email",
  "product_feed",
] as const satisfies readonly Channel[]
export type MockChannel = (typeof MOCK_CHANNELS)[number]

const NONE: Capabilities = {
  create_campaign: false,
  update_budget: false,
  pause: false,
  resume: false,
  get_status: false,
  get_spend: false,
  get_conversions: false,
  upload_feed: false,
}

const ADS: Capabilities = {
  ...NONE,
  create_campaign: true,
  update_budget: true,
  pause: true,
  resume: true,
  get_status: true,
  get_spend: true,
  get_conversions: true,
}

export const MOCK_CAPABILITIES: Readonly<Record<MockChannel, Capabilities>> = {
  google_ads: ADS,
  meta_ads: ADS,
  tiktok_ads: ADS,
  // An e-mail campaign has no media spend and no budget to change.
  email: {
    ...NONE,
    create_campaign: true,
    pause: true,
    resume: true,
    get_status: true,
    get_conversions: true,
  },
  product_feed: { ...NONE, upload_feed: true },
}

/** What the mock provider does with a create call. */
export type CreateBehaviour =
  | "accept"
  | "reject"
  /** Fails before the request leaves: `definitely_not_sent`, retryable. */
  | "timeout_before_send"
  /** The provider creates the campaign but the answer is lost: `maybe_sent`. */
  | "timeout_after_create"
  /** The provider creates the campaign and answers garbage: `invalid_response`. */
  | "invalid_response"

export type CampaignScript = {
  /** Behaviour per create attempt; the last entry repeats. Default `["accept"]`. */
  create?: CreateBehaviour[]
  /** Spend per active day in minor units, capped at the daily budget. Default: the daily budget. */
  spend_per_day_minor?: number
  conversions_per_day?: number
  value_per_conversion_minor?: number
  /** The provider changes the status on its own this many seconds after creation. */
  drift?: { after_s: number; to: ProviderCampaignStatus }
}

export type MockAdapterOptions = {
  /** Injected clock; tests pass a fixed one. */
  now?: () => Date
  /** Scripts keyed by campaign idempotency key. */
  scripts?: Record<string, CampaignScript>
  /** Seconds after a day ends before its spend is final. Default 3 hours. */
  spend_delay_s?: number
  /** Variant ids the feed provider rejects. */
  feed_reject_variant_ids?: string[]
}

type StoredCampaign = {
  ref: string
  key: string
  store_id: string
  budget: Budget
  /** Budget changes in time order, ms epoch (first entry: creation). */
  budget_history: { at: number; daily_minor: number }[]
  created_at: number
  /** Status changes in time order, ms epoch. */
  history: { at: number; status: ProviderCampaignStatus }[]
}

const DAY_MS = 86_400_000

function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`)
}

function dayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function validRange(range: DateRange): { from: number; to: number } {
  if (
    !calendarDaySchema.safeParse(range.from).success ||
    !calendarDaySchema.safeParse(range.to).success
  ) {
    throw notSent("invalid_request", "invalid date range")
  }
  const from = dayStart(range.from)
  const to = dayStart(range.to)
  if (to < from || (to - from) / DAY_MS > 366) {
    throw notSent("invalid_request", "invalid date range")
  }
  return { from, to }
}

export class MockChannelAdapter implements MarketingChannelAdapter {
  readonly id: string
  readonly kind = "mock" as const
  readonly capabilities: Capabilities

  private readonly now: () => Date
  private readonly scripts: Record<string, CampaignScript>
  private readonly spendDelayMs: number
  private readonly feedRejects: ReadonlySet<string>
  private readonly campaigns = new Map<string, StoredCampaign>() // by key
  private readonly byRef = new Map<string, StoredCampaign>()
  private readonly createAttempts = new Map<string, number>()
  private readonly feeds = new Map<
    string,
    { feed_id: string; accepted: number; rejected: number }
  >()
  private seq = 0

  /** Test visibility: how many campaigns the provider holds. */
  get providerCampaignCount(): number {
    return this.campaigns.size
  }

  constructor(
    readonly channel: MockChannel,
    options: MockAdapterOptions = {}
  ) {
    this.id = `mock_${channel}`
    this.capabilities = { ...MOCK_CAPABILITIES[channel] }
    this.now = options.now ?? (() => new Date())
    this.scripts = options.scripts ?? {}
    this.spendDelayMs = (options.spend_delay_s ?? 3 * 3600) * 1000
    this.feedRejects = new Set(options.feed_reject_variant_ids ?? [])
  }

  // -- provider simulation (returns raw, untrusted answers) -----------------

  private statusAt(c: StoredCampaign, at: number): ProviderCampaignStatus {
    const drift = this.scripts[c.key]?.drift
    let status = c.history[0].status
    const events = [...c.history]
    if (drift) {
      events.push({ at: c.created_at + drift.after_s * 1000, status: drift.to })
      events.sort((a, b) => a.at - b.at)
    }
    for (const e of events) {
      if (e.at <= at) {
        status = e.status
      }
    }
    return status
  }

  private rawSnapshot(c: StoredCampaign): unknown {
    const now = this.now().getTime()
    return {
      external_campaign_ref: c.ref,
      idempotency_key: c.key,
      status: this.statusAt(c, now),
      daily_budget_minor: c.budget.daily_minor,
      currency: c.budget.currency,
      observed_at: new Date(now).toISOString(),
    }
  }

  private snapshot(c: StoredCampaign): CampaignSnapshot {
    const p = parseProvider(providerCampaignSchema, this.rawSnapshot(c))
    return {
      external_campaign_ref: p.external_campaign_ref,
      idempotency_key: p.idempotency_key,
      status: p.status,
      budget: { daily_minor: p.daily_budget_minor, currency: p.currency },
      observed_at: p.observed_at,
      kind: this.kind,
    }
  }

  private find(ref: CampaignRef): StoredCampaign {
    const c = this.byRef.get(ref.external_campaign_ref)
    if (!c) {
      throw new ChannelError(
        "not_found",
        "rejected",
        false,
        "campaign not found"
      )
    }
    return c
  }

  private setStatus(c: StoredCampaign, status: ProviderCampaignStatus): void {
    c.history.push({ at: this.now().getTime(), status })
  }

  /** The ref must be the campaign the key and the authorised store name. */
  private assertSameCampaign(
    c: StoredCampaign,
    key: string,
    gov: GovernedCall
  ): void {
    if (c.key !== key) {
      throw notSent("invalid_request", "campaign key does not match")
    }
    if (c.store_id !== gov.request.store_id) {
      throw notSent(
        "authorization_mismatch",
        "authorisation was given for a different store"
      )
    }
  }

  // -- adapter API -----------------------------------------------------------

  async createCampaign(
    spec: CampaignSpec,
    gov: GovernedCall
  ): Promise<CampaignAck> {
    assertCapability(this, "create_campaign")
    const s = validateRequest(campaignSpecSchema, spec)
    assertGoverned(gov, {
      capability: "create_campaign",
      resource_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
      store_id: s.store_id,
      adapter_kind: this.kind,
      amount_minor: s.budget.daily_minor,
      currency: s.budget.currency,
    })

    const attempt = (this.createAttempts.get(s.idempotency_key) ?? 0) + 1
    this.createAttempts.set(s.idempotency_key, attempt)
    const plan = this.scripts[s.idempotency_key]?.create ?? ["accept"]
    const behaviour = plan[Math.min(attempt, plan.length) - 1]

    if (behaviour === "timeout_before_send") {
      throw new ChannelError("timeout_before_send", "definitely_not_sent", true)
    }
    const existing = this.campaigns.get(s.idempotency_key)
    if (behaviour === "reject" && !existing) {
      throw new ChannelError("provider_rejected", "rejected", false)
    }

    let raw: unknown
    if (existing) {
      raw = {
        external_campaign_ref: existing.ref,
        status: this.statusAt(existing, this.now().getTime()),
        deduplicated: true,
      }
    } else {
      this.seq += 1
      const at = this.now().getTime()
      const c: StoredCampaign = {
        ref: `${this.id}:cmp_${this.seq}`,
        key: s.idempotency_key,
        store_id: s.store_id,
        budget: { ...s.budget },
        budget_history: [{ at, daily_minor: s.budget.daily_minor }],
        created_at: at,
        history: [{ at, status: "active" }],
      }
      this.campaigns.set(c.key, c)
      this.byRef.set(c.ref, c)
      if (behaviour === "timeout_after_create") {
        throw new ChannelError("timeout_after_send", "maybe_sent", false)
      }
      raw =
        behaviour === "invalid_response"
          ? { id: c.ref, state: "RUNNING" }
          : {
              external_campaign_ref: c.ref,
              status: "active",
              deduplicated: false,
            }
    }
    const ack = parseProvider(providerCreateSchema, raw)
    return { ...ack, kind: this.kind }
  }

  async updateBudget(
    ref: CampaignRef & { campaign_id: string; idempotency_key: string },
    budget: Budget,
    gov: GovernedCall
  ): Promise<CampaignSnapshot> {
    assertCapability(this, "update_budget")
    const b = validateRequest(budgetSchema, budget)
    // Governance first (review L4): an unauthorised caller learns nothing about the campaign.
    assertGoverned(gov, {
      capability: "update_budget",
      resource_id: ref.campaign_id,
      idempotency_key: ref.idempotency_key,
      store_id: gov.request.store_id ?? "",
      adapter_kind: this.kind,
      amount_minor: b.daily_minor,
      currency: b.currency,
    })
    const c = this.find(ref)
    this.assertSameCampaign(c, ref.idempotency_key, gov)
    if (b.currency !== c.budget.currency) {
      throw notSent("invalid_request", "currency does not match the campaign")
    }
    c.budget = { ...b }
    c.budget_history.push({
      at: this.now().getTime(),
      daily_minor: b.daily_minor,
    })
    return this.snapshot(c)
  }

  /** Not governed on purpose: pausing stops spend and must work as an emergency stop. */
  async pause(ref: CampaignRef): Promise<CampaignSnapshot> {
    assertCapability(this, "pause")
    const c = this.find(ref)
    const status = this.statusAt(c, this.now().getTime())
    if (status === "active") {
      this.setStatus(c, "paused")
    }
    return this.snapshot(c)
  }

  async resume(
    ref: CampaignRef & { campaign_id: string; idempotency_key: string },
    gov: GovernedCall
  ): Promise<CampaignSnapshot> {
    assertCapability(this, "resume")
    // Governance first (review L4); the amount check runs once the budget is known.
    assertGoverned(gov, {
      capability: "resume",
      resource_id: ref.campaign_id,
      idempotency_key: ref.idempotency_key,
      store_id: gov.request.store_id ?? "",
      adapter_kind: this.kind,
    })
    const c = this.find(ref)
    this.assertSameCampaign(c, ref.idempotency_key, gov)
    if (
      gov.request.amount_minor === undefined ||
      gov.request.currency !== c.budget.currency ||
      gov.request.amount_minor < c.budget.daily_minor
    ) {
      throw notSent(
        "authorization_mismatch",
        "authorised amount does not cover this call"
      )
    }
    const status = this.statusAt(c, this.now().getTime())
    if (status === "ended" || status === "rejected_by_policy") {
      throw new ChannelError(
        "provider_rejected",
        "rejected",
        false,
        `campaign is ${status}`
      )
    }
    if (status === "paused") {
      this.setStatus(c, "active")
    }
    return this.snapshot(c)
  }

  async getStatus(ref: CampaignRef): Promise<CampaignSnapshot> {
    assertCapability(this, "get_status")
    return this.snapshot(this.find(ref))
  }

  async findCampaign(ref: {
    idempotency_key: string
  }): Promise<CampaignSnapshot | null> {
    assertCapability(this, "get_status")
    const c = this.campaigns.get(ref.idempotency_key)
    return c ? this.snapshot(c) : null
  }

  /** Days on which the campaign was active at any moment, that have ended by `now`. */
  private activeDays(
    c: StoredCampaign,
    range: DateRange
  ): { day: string; end: number }[] {
    const { from, to } = validRange(range)
    const now = this.now().getTime()
    const out: { day: string; end: number }[] = []
    for (let start = from; start <= to; start += DAY_MS) {
      const end = start + DAY_MS
      if (end > now || end <= c.created_at) {
        continue
      }
      let active = this.statusAt(c, Math.max(start, c.created_at)) === "active"
      for (const e of c.history) {
        if (e.at >= start && e.at < end && e.status === "active") {
          active = true
        }
      }
      if (active) {
        out.push({ day: dayString(start), end })
      }
    }
    return out
  }

  /** Highest daily budget in force at any moment of [start, end). History is time-ordered (appended with now()); a clock going backwards breaks that. */
  private maxBudgetIn(c: StoredCampaign, start: number, end: number): number {
    let inForce = c.budget_history[0].daily_minor
    let max = 0
    let started = false
    for (const e of c.budget_history) {
      if (e.at <= start) {
        inForce = e.daily_minor
      } else if (e.at < end) {
        if (!started) {
          max = inForce
          started = true
        }
        max = Math.max(max, e.daily_minor)
      }
    }
    return started ? max : inForce
  }

  async getSpend(ref: CampaignRef, range: DateRange): Promise<SpendReport> {
    assertCapability(this, "get_spend")
    const c = this.find(ref)
    const script = this.scripts[c.key] ?? {}
    const now = this.now().getTime()
    const days = this.activeDays(c, range)
    const raw = {
      external_campaign_ref: c.ref,
      currency: c.budget.currency,
      days: days.map((d) => {
        // A day spends at most the highest budget in force during that day, not today's budget.
        const cap = this.maxBudgetIn(c, d.end - DAY_MS, d.end)
        return {
          day: d.day,
          amount_minor: Math.min(script.spend_per_day_minor ?? cap, cap),
          final: d.end + this.spendDelayMs <= now,
        }
      }),
    }
    const p = parseProvider(providerSpendSchema, raw)
    const { to } = validRange(range)
    const rangeEnded = to + DAY_MS + this.spendDelayMs <= now
    return {
      external_campaign_ref: p.external_campaign_ref,
      currency: p.currency,
      days: p.days.map((d) => ({
        day: d.day,
        amount_minor: d.amount_minor,
        currency: p.currency,
        label: d.final ? "actual" : "pending",
      })),
      total_minor: p.days.reduce((sum, d) => sum + d.amount_minor, 0),
      complete: rangeEnded && p.days.every((d) => d.final),
      kind: this.kind,
    }
  }

  async getConversions(
    ref: CampaignRef,
    range: DateRange
  ): Promise<ConversionReport> {
    assertCapability(this, "get_conversions")
    const c = this.find(ref)
    const script = this.scripts[c.key] ?? {}
    const days = this.activeDays(c, range).length
    const conversions = days * (script.conversions_per_day ?? 0)
    const raw = {
      external_campaign_ref: c.ref,
      conversions,
      value_minor: conversions * (script.value_per_conversion_minor ?? 0),
      currency: c.budget.currency,
    }
    const p = parseProvider(providerConversionsSchema, raw)
    return { ...p, source: "provider_reported", kind: this.kind }
  }

  async uploadFeed(feed: FeedUpload, gov: GovernedCall): Promise<FeedAck> {
    assertCapability(this, "upload_feed")
    const f = validateRequest(feedUploadSchema, feed)
    assertGoverned(gov, {
      capability: "upload_feed",
      resource_id: f.feed_id,
      idempotency_key: f.idempotency_key,
      store_id: f.store_id,
      adapter_kind: this.kind,
    })
    const prior = this.feeds.get(f.idempotency_key)
    let raw: unknown
    if (prior) {
      raw = {
        feed_id: prior.feed_id,
        accepted_items: prior.accepted,
        rejected_items: prior.rejected,
        deduplicated: true,
      }
    } else {
      const rejected = f.items.filter((i) =>
        this.feedRejects.has(i.variant_id)
      ).length
      const stored = {
        feed_id: f.feed_id,
        accepted: f.items.length - rejected,
        rejected,
      }
      this.feeds.set(f.idempotency_key, stored)
      raw = {
        feed_id: stored.feed_id,
        accepted_items: stored.accepted,
        rejected_items: stored.rejected,
        deduplicated: false,
      }
    }
    const p = parseProvider(providerFeedSchema, raw)
    return { ...p, kind: this.kind }
  }
}

export function createMockAdapter(
  channel: MockChannel,
  options?: MockAdapterOptions
): MockChannelAdapter {
  return new MockChannelAdapter(channel, options)
}
