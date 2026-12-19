import { sumMinor } from "../ops/money"
import { roasBp } from "../pricing/profitability"
import { MARKETING_RULES_VERSION, type ValueLabel } from "./types"

/**
 * Attribution (contract 8.3; brief deliverable 5). Extends PROMPT-008's
 * measurement (product-lifecycle.md 8.1): paid = an order whose payment our
 * provider captured, read from Medusa when the summary runs, never copied.
 *
 * - Provider-reported conversions are kept apart from internally verified
 *   paid orders and are never added together.
 * - Order claims are deduplicated by order: an order counts once, however
 *   many providers or campaigns claim it. An order claimed by more than one
 *   campaign is `contested` and credited to none of them.
 * - Nothing here is causal. A claim says a provider saw a conversion after an
 *   ad; it does not say the ad caused the order.
 */

export const ATTRIBUTION_RULE_ID = "attribution-v1"
export const NOT_CAUSAL_NOTICE =
  "Correlation only: provider-reported conversions and verified orders after a campaign do not show that the campaign caused them."

export type ProviderAggregate = {
  campaign_id: string
  conversions: number
  value_minor: number
  currency: string
  kind: "mock" | "live"
}

export type OrderClaim = {
  campaign_id: string
  order_id: string
}

export type VerifiedOrder = {
  order_id: string
  store_id: string | null
  paid_verified: boolean
  /**
   * True when our provider refunded any amount of the order (70 refund
   * adjustment). A refunded order is never credited, in full or in part, and
   * is counted as `refunded`, so the report shows what refunds removed.
   */
  refunded?: boolean
  /** Net sales of the order (ex VAT, after discounts), minor units. */
  net_sales_minor: number
  currency: string
}

export type CampaignSpend = {
  campaign_id: string
  amount_minor: number
  currency: string
  /** True when every day of the range is final at the provider. */
  complete: boolean
  kind: "mock" | "live"
}

export type ClaimStatus =
  | "verified_paid"
  | "not_found"
  | "not_paid"
  | "refunded"
  | "other_store"
  | "currency_mismatch"

export type CampaignAttribution = {
  campaign_id: string
  provider_reported: {
    conversions: number
    value_minor: number
    label: ValueLabel
    source: "provider_reported"
  }
  verified: {
    orders: number
    net_sales_minor: number
    label: ValueLabel
  }
  contested_orders: number
  spend: { amount_minor: number; label: ValueLabel } | null
  /** ROAS on verified orders only; null when spend is 0, missing or not final. */
  verified_roas_bp: number | null
  verified_roas_reason: "ok" | "no_spend" | "spend_pending" | null
}

export type AttributionSummary = {
  rule_id: typeof ATTRIBUTION_RULE_ID
  rule_version: typeof MARKETING_RULES_VERSION
  store_id: string
  currency: string
  causal: false
  notice: typeof NOT_CAUSAL_NOTICE
  campaigns: CampaignAttribution[]
  orders: {
    claimed: number
    verified_paid: number
    contested: number
    unverified: Record<Exclude<ClaimStatus, "verified_paid">, number>
  }
}

export function claimStatus(
  order: VerifiedOrder | null,
  store_id: string,
  currency: string
): ClaimStatus {
  if (!order) return "not_found"
  if (order.store_id !== store_id) return "other_store"
  // Refund adjustment (70): any refund removes the whole order from verified
  // revenue (conservative: a partial refund is not credited pro rata).
  if (order.refunded) return "refunded"
  if (!order.paid_verified) return "not_paid"
  if (order.currency !== currency) return "currency_mismatch"
  return "verified_paid"
}

const labelOf = (kind: "mock" | "live", live: ValueLabel): ValueLabel =>
  kind === "mock" ? "simulated" : live

export function summariseAttribution(input: {
  store_id: string
  currency: string
  campaign_ids: readonly string[]
  aggregates: readonly ProviderAggregate[]
  claims: readonly OrderClaim[]
  orders: ReadonlyMap<string, VerifiedOrder | null>
  spend: readonly CampaignSpend[]
}): AttributionSummary {
  const { store_id, currency } = input
  const claimants = new Map<string, Set<string>>()
  for (const c of input.claims) {
    const set = claimants.get(c.order_id) ?? new Set<string>()
    set.add(c.campaign_id)
    claimants.set(c.order_id, set)
  }
  const unverified = {
    not_found: 0,
    not_paid: 0,
    refunded: 0,
    other_store: 0,
    currency_mismatch: 0,
  }
  let verifiedCount = 0
  let contested = 0
  const credited = new Map<string, number[]>() // campaign -> net sales of credited orders
  const contestedBy = new Map<string, number>()
  for (const [order_id, campaigns] of [...claimants.entries()].sort()) {
    const status = claimStatus(
      input.orders.get(order_id) ?? null,
      store_id,
      currency
    )
    if (status !== "verified_paid") {
      unverified[status] += 1
      continue
    }
    verifiedCount += 1
    if (campaigns.size > 1) {
      contested += 1
      for (const c of campaigns)
        contestedBy.set(c, (contestedBy.get(c) ?? 0) + 1)
      continue
    }
    const [campaign] = [...campaigns]
    const list = credited.get(campaign) ?? []
    list.push(input.orders.get(order_id)!.net_sales_minor)
    credited.set(campaign, list)
  }

  const campaigns: CampaignAttribution[] = [...new Set(input.campaign_ids)]
    .sort()
    .map((campaign_id) => {
      const aggs = input.aggregates.filter(
        (a) => a.campaign_id === campaign_id && a.currency === currency
      )
      const providerKind = aggs.some((a) => a.kind === "live") ? "live" : "mock"
      const net = sumMinor(credited.get(campaign_id) ?? [])
      const spends = input.spend.filter(
        (s) => s.campaign_id === campaign_id && s.currency === currency
      )
      const spendTotal = sumMinor(spends.map((s) => s.amount_minor))
      const spendComplete = spends.length > 0 && spends.every((s) => s.complete)
      const spendKind = spends.some((s) => s.kind === "live") ? "live" : "mock"
      let roas: number | null = null
      let reason: CampaignAttribution["verified_roas_reason"] = null
      if (!spends.length) reason = "no_spend"
      else if (!spendComplete) reason = "spend_pending"
      else if (spendTotal === 0) reason = "no_spend"
      else {
        roas = roasBp(net, spendTotal)
        reason = "ok"
      }
      return {
        campaign_id,
        provider_reported: {
          conversions: aggs.reduce((n, a) => n + a.conversions, 0),
          value_minor: sumMinor(aggs.map((a) => a.value_minor)),
          label: labelOf(providerKind, "estimated"),
          source: "provider_reported" as const,
        },
        verified: {
          orders: (credited.get(campaign_id) ?? []).length,
          net_sales_minor: net,
          label: "actual" as ValueLabel,
        },
        contested_orders: contestedBy.get(campaign_id) ?? 0,
        spend: spends.length
          ? {
              amount_minor: spendTotal,
              label: spendComplete
                ? labelOf(spendKind, "actual")
                : ("pending" as ValueLabel),
            }
          : null,
        verified_roas_bp: roas,
        verified_roas_reason: reason,
      }
    })

  return {
    rule_id: ATTRIBUTION_RULE_ID,
    rule_version: MARKETING_RULES_VERSION,
    store_id,
    currency,
    causal: false,
    notice: NOT_CAUSAL_NOTICE,
    campaigns,
    orders: {
      claimed: claimants.size,
      verified_paid: verifiedCount,
      contested,
      unverified,
    },
  }
}
