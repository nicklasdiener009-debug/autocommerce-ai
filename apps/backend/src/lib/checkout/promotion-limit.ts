/**
 * B126-02 (decision F1, coordinator 2026-12-12): promotion usage limits.
 *
 * Medusa counts a promotion's use (`registerUsage`) only when the order is
 * created, which in this shop is after the customer paid. Two guards:
 *
 * 1. Before payment, checkout start refuses a cart whose promotion (or its
 *    campaign budget) has no room left (`promotionLimitProblem`), so an
 *    overrun after payment is rare.
 * 2. When a race still makes the last use run over (two carts started while
 *    one use was left, both paid), the paid order is honoured at the paid
 *    price, never refunded: the limit is raised by exactly the missing room
 *    and the overrun is raised as an ops alert (`promotion-overrun.ts`).
 *
 * Pure code: the same `usageNeeds` mirrors Medusa 2.23.1's registerUsage
 * rules (promotion `limit`, campaign budgets usage, spend, use_by_attribute,
 * spend_by_attribute) for the pre-check and for the grant.
 */

export const PROMOTION_LIMIT_CODE = "promotion_limit_reached" as const
export const PROMOTION_LIMIT_MESSAGE =
  "A promotion code on this cart has reached its usage limit; remove it and try again"

/**
 * Cart fields the pre-check reads (checkout start's single cart read). The
 * counters themselves are read fresh from the promotion module.
 */
export const PROMOTION_LIMIT_CART_FIELDS = [
  "email",
  "customer.id",
  "items.adjustments.code",
  "items.adjustments.amount",
  "shipping_methods.adjustments.code",
  "shipping_methods.adjustments.amount",
]

/** Medusa's CampaignBudgetType values. */
export type BudgetType =
  "spend" | "usage" | "use_by_attribute" | "spend_by_attribute"

export type LimitPromotion = {
  id: string
  code?: string | null
  limit?: number | null
  used?: number | null
  campaign?: {
    id?: string | null
    budget?: {
      id: string
      type: BudgetType | string
      limit?: unknown
      used?: unknown
      attribute?: string | null
    } | null
  } | null
}

/** One registered use, as Medusa's completeCart builds it per adjustment. */
export type UsageAction = { code: string; amount: unknown }

export type UsageNeed =
  | {
      scope: "promotion"
      promotion_id: string
      limit: number
      used: number
      add: number
    }
  | {
      scope: "budget"
      promotion_id: string
      budget_id: string
      budget_type: BudgetType
      limit: number
      used: number
      add: number
    }
  | {
      scope: "budget_attribute"
      promotion_id: string
      budget_id: string
      budget_type: BudgetType
      /** Opaque to reports: may be an e-mail address, never logged. */
      attribute_value: string
      limit: number
      used: number
      add: number
    }

const EPS = 1e-9

export function num(v: unknown): number {
  if (v === null || v === undefined) return 0
  if (typeof v === "number") return v
  if (typeof v === "string") return Number(v)
  if (typeof v === "object") {
    const o = v as {
      numeric?: unknown
      value?: unknown
      toJSON?: () => unknown
    }
    if (typeof o.numeric === "number") return o.numeric
    if (o.value !== undefined) return Number(o.value)
    if (typeof o.toJSON === "function") return Number(o.toJSON())
  }
  return Number(v)
}

/** A limit is set when it is a positive number (Medusa treats 0/null as none for budgets). */
function budgetLimit(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = num(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function overruns(need: UsageNeed): boolean {
  return need.used + need.add > need.limit + EPS
}

/**
 * What registering `actions` would add to each limited counter.
 * `attributeUsed(budgetId, value)` returns the per-attribute usage so far.
 * Promotions without any limit produce no need.
 */
export function usageNeeds(
  promotions: LimitPromotion[],
  actions: UsageAction[],
  context: Record<string, string | null | undefined>,
  attributeUsed: (budgetId: string, value: string) => number
): UsageNeed[] {
  const byCode = new Map(
    promotions.filter((p) => p?.code).map((p) => [String(p.code), p])
  )
  const amountByCode = new Map<string, number>()
  for (const a of actions) {
    if (!a?.code || !byCode.has(a.code)) continue
    amountByCode.set(a.code, (amountByCode.get(a.code) ?? 0) + num(a.amount))
  }
  const needs: UsageNeed[] = []
  // Budgets shared by several promotions of one campaign add up.
  const budgetNeeds = new Map<string, UsageNeed>()
  for (const [code, amount] of amountByCode) {
    const p = byCode.get(code)!
    if (typeof p.limit === "number") {
      needs.push({
        scope: "promotion",
        promotion_id: p.id,
        limit: p.limit,
        used: num(p.used),
        add: 1,
      })
    }
    const b = p.campaign?.budget
    const limit = budgetLimit(b?.limit)
    if (!b || limit === null) continue
    const type = b.type as BudgetType
    const add = type === "spend" || type === "spend_by_attribute" ? amount : 1
    if (type === "usage" || type === "spend") {
      const prev = budgetNeeds.get(b.id)
      if (prev) {
        prev.add += add
      } else {
        const n: UsageNeed = {
          scope: "budget",
          promotion_id: p.id,
          budget_id: b.id,
          budget_type: type,
          limit,
          used: num(b.used),
          add,
        }
        budgetNeeds.set(b.id, n)
        needs.push(n)
      }
    } else if (type === "use_by_attribute" || type === "spend_by_attribute") {
      const value = b.attribute ? context[b.attribute] : null
      if (!value) continue
      const key = `${b.id}\u0000${value}`
      const prev = budgetNeeds.get(key)
      if (prev) {
        prev.add += add
      } else {
        const n: UsageNeed = {
          scope: "budget_attribute",
          promotion_id: p.id,
          budget_id: b.id,
          budget_type: type,
          attribute_value: value,
          limit,
          used: attributeUsed(b.id, value),
          add,
        }
        budgetNeeds.set(key, n)
        needs.push(n)
      }
    }
  }
  return needs
}

/** The adjustments of a cart as Medusa's completeCart registers them. */
export function cartUsageActions(cart: any): UsageAction[] {
  const out: UsageAction[] = []
  for (const line of [
    ...(cart?.items ?? []),
    ...(cart?.shipping_methods ?? []),
  ]) {
    for (const adj of line?.adjustments ?? []) {
      if (adj?.code) out.push({ code: String(adj.code), amount: adj.amount })
    }
  }
  return out
}

/** Medusa's registrationContext for a cart. */
export function cartUsageContext(cart: any) {
  return {
    customer_id: cart?.customer?.id ?? null,
    customer_email: cart?.email ?? null,
  }
}

/** The attribute budgets of a cart's promotions (for the usage lookup). */
export function attributeBudgetIds(promotions: LimitPromotion[]): string[] {
  return [
    ...new Set(
      promotions
        .map((p) => p?.campaign?.budget)
        .filter(
          (b): b is NonNullable<typeof b> =>
            !!b &&
            (b.type === "use_by_attribute" || b.type === "spend_by_attribute")
        )
        .map((b) => b.id)
    ),
  ]
}

/** The first need that has no room left, or null. */
export function promotionLimitProblem(
  cart: any,
  attributeUsed: (budgetId: string, value: string) => number = () => 0
): UsageNeed | null {
  const needs = usageNeeds(
    cart?.promotions ?? [],
    cartUsageActions(cart),
    cartUsageContext(cart),
    attributeUsed
  )
  return needs.find(overruns) ?? null
}

/** Medusa 2.23.1 registerUsage's refusals for a full limit or budget. */
const LIMIT_MESSAGES = new Set([
  "Promotion usage exceeds the limit.",
  "Promotion usage exceeds the budget limit.",
])

export function isUsageLimitError(e: unknown): boolean {
  const err = e as { type?: unknown; message?: unknown } | null
  return (
    !!err &&
    err.type === "not_allowed" &&
    typeof err.message === "string" &&
    LIMIT_MESSAGES.has(err.message)
  )
}

/** Log/alert view of a need: opaque ids and numbers only, no attribute value. */
export function overrunEvidence(need: UsageNeed) {
  return {
    scope: need.scope,
    promotion_id: need.promotion_id,
    budget_id: "budget_id" in need ? need.budget_id : undefined,
    budget_type: "budget_type" in need ? need.budget_type : undefined,
    limit: need.limit,
    used: need.used,
    add: need.add,
  }
}
