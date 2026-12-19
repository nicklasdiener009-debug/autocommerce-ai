import { randomUUID } from "node:crypto"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../log"
import {
  isUsageLimitError,
  overrunEvidence,
  overruns,
  usageNeeds,
  type LimitPromotion,
  type UsageAction,
  type UsageNeed,
} from "./promotion-limit"

/**
 * B126-02 (decision F1): a paid order whose promotion ran over its usage
 * limit is honoured at the paid price, not refunded.
 *
 * In this shop Medusa's `registerUsage` runs only inside completeCartWorkflow
 * (Medusa 2.23.1 has no other caller), and store carts complete only through
 * the Stripe webhook after payment (AG6-02, `/store/carts/:id/complete` is
 * blocked; start refuses a zero total). So a usage-limit refusal there always
 * means a paid cart. Without this, the refusal fails the whole completion:
 * no order for a paid customer.
 *
 * On that refusal the wrapper raises the full counter by exactly the missing
 * room (promotion `limit`, campaign budget `limit`, or for per-attribute
 * budgets lowers that attribute's usage row to the room left), records an
 * ops alert, and runs Medusa's own registerUsage again (which re-checks under
 * its row locks). It retries a few times, because a concurrent completion may
 * take the granted room first. Every other error passes through unchanged.
 */

export const OVERRUN_KV_PREFIX = "promo_overrun:"
export const MAX_GRANT_ATTEMPTS = 5

export type PromotionModuleLike = {
  listPromotions(
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ): Promise<LimitPromotion[]>
  updatePromotions(data: { id: string; limit: number }[]): Promise<unknown>
  updateCampaignBudgets(data: { id: string; limit: number }[]): Promise<unknown>
  listCampaignBudgetUsages(
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ): Promise<{ id: string; used?: unknown }[]>
  updateCampaignBudgetUsages(
    data: { id: string; used: number }[]
  ): Promise<unknown>
}

export type OverrunReporter = (needs: UsageNeed[]) => Promise<void>

type Knex = { raw(sql: string, bindings?: unknown[]): Promise<unknown> }
type Logger = { warn(m: string): void; error(m: string): void }

/**
 * Reads the counters fresh and returns the needs that have no room left.
 * `heldByCode` (checkout start, B158-05) adds the uses other live checkouts
 * hold per code to each promotion's own `used` (promotion-hold.ts).
 */
export async function overrunNeeds(
  svc: PromotionModuleLike,
  actions: UsageAction[],
  context: Record<string, string | null | undefined>,
  heldByCode?: Map<string, number>
): Promise<UsageNeed[]> {
  const codes = [...new Set(actions.map((a) => a?.code).filter(Boolean))]
  if (!codes.length) return []
  const promotions = await svc.listPromotions(
    { code: codes },
    { relations: ["campaign", "campaign.budget"] }
  )
  const usage = new Map<string, number>()
  for (const p of promotions) {
    const b = p.campaign?.budget
    if (!b?.attribute) continue
    if (b.type !== "use_by_attribute" && b.type !== "spend_by_attribute")
      continue
    const value = context[b.attribute]
    if (!value) continue
    const rows = await svc.listCampaignBudgetUsages({
      budget_id: b.id,
      attribute_value: value,
    })
    usage.set(`${b.id}\u0000${value}`, Number(rows[0]?.used ?? 0))
  }
  const codeOf = new Map(promotions.map((p) => [p.id, String(p.code ?? "")]))
  return usageNeeds(
    promotions,
    actions,
    context,
    (id, value) => usage.get(`${id}\u0000${value}`) ?? 0
  )
    .map((n) =>
      n.scope === "promotion" && heldByCode
        ? {
            ...n,
            used: n.used + (heldByCode.get(codeOf.get(n.promotion_id)!) ?? 0),
          }
        : n
    )
    .filter(overruns)
}

/** Makes exactly the missing room for each need. */
export async function grantRoom(svc: PromotionModuleLike, needs: UsageNeed[]) {
  for (const n of needs) {
    if (n.scope === "promotion") {
      await svc.updatePromotions([
        { id: n.promotion_id, limit: n.used + n.add },
      ])
    } else if (n.scope === "budget") {
      await svc.updateCampaignBudgets([
        { id: n.budget_id, limit: n.used + n.add },
      ])
    } else {
      // A per-attribute limit (e.g. one use per customer) is shared by every
      // customer: raising it would give all of them more. Lower only this
      // attribute's own usage row, so its total lands exactly on the limit.
      const [row] = await svc.listCampaignBudgetUsages({
        budget_id: n.budget_id,
        attribute_value: n.attribute_value,
      })
      if (n.add > n.limit) {
        // One order alone is bigger than the per-attribute limit (the budget
        // was changed after checkout start): only a raise can fit it.
        await svc.updateCampaignBudgets([{ id: n.budget_id, limit: n.add }])
        if (row) await svc.updateCampaignBudgetUsages([{ id: row.id, used: 0 }])
      } else if (row) {
        await svc.updateCampaignBudgetUsages([
          { id: row.id, used: n.limit - n.add },
        ])
      }
    }
  }
}

type RegisterUsage = (
  computedActions: UsageAction[],
  registrationContext: Record<string, string | null | undefined>,
  sharedContext?: Record<string, unknown>
) => Promise<unknown>

/**
 * Wraps a registerUsage implementation. `reporterFor(this)` gives the alert
 * reporter for the module instance the call runs on.
 */
export function honourPaidOverrun(
  original: RegisterUsage,
  reporterFor: (svc: any) => OverrunReporter
): RegisterUsage {
  return async function registerUsage(
    this: PromotionModuleLike,
    computedActions,
    registrationContext,
    sharedContext
  ) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await original.call(
          this,
          computedActions,
          registrationContext,
          sharedContext
        )
      } catch (e) {
        // A caller's own transaction is aborted by the refusal: cannot retry.
        if (
          !isUsageLimitError(e) ||
          attempt >= MAX_GRANT_ATTEMPTS ||
          sharedContext?.transactionManager
        ) {
          throw e
        }
        const needs = await overrunNeeds(
          this,
          computedActions ?? [],
          registrationContext ?? {}
        )
        if (!needs.length) {
          // The room came back (e.g. a compensation reverted a use): retry.
          continue
        }
        await grantRoom(this, needs)
        await reporterFor(this)(needs)
      }
    }
  }
}

/** Durable record for the alert pass (ops_alert_kv, one row per overrun). */
export async function recordOverrun(knex: Knex, need: UsageNeed, at: number) {
  await knex.raw(`insert into ops_alert_kv (id, value) values (?, ?::jsonb)`, [
    `${OVERRUN_KV_PREFIX}${randomUUID()}`,
    JSON.stringify({ at, ...overrunEvidence(need) }),
  ])
}

/** Overruns recorded since `since` (ms); older rows are pruned. */
export async function overrunCount(knex: Knex, since: number) {
  const iso = new Date(since).toISOString()
  await knex.raw(
    `delete from ops_alert_kv where id like ? and created_at < ?`,
    [`${OVERRUN_KV_PREFIX}%`, iso]
  )
  const r = (await knex.raw(
    `select count(*)::int as n from ops_alert_kv where id like ? and created_at >= ? and deleted_at is null`,
    [`${OVERRUN_KV_PREFIX}%`, iso]
  )) as { rows: { n: number }[] }
  return Number(r.rows[0]?.n ?? 0)
}

/**
 * Logs `checkout promotion.usage_overrun` (warn) and writes the alert row.
 * Never throws: the paid order must be created even if alerting fails (the
 * log line is then the only trace, plus `promotion.overrun_alert_failed`).
 */
export function containerReporter(cradle: any): OverrunReporter {
  const resolve = (key: string) => {
    try {
      return cradle?.[key]
    } catch {
      return undefined
    }
  }
  return async (needs) => {
    const logger: Logger = resolve(ContainerRegistrationKeys.LOGGER) ?? console
    const knex: Knex | undefined = resolve(
      ContainerRegistrationKeys.PG_CONNECTION
    )
    const at = Date.now()
    for (const n of needs) {
      logger.warn(
        formatLog("checkout", "promotion.usage_overrun", {
          ...overrunEvidence(n),
          honoured: true,
        })
      )
      let failed: string | null = knex ? null : "no_pg_connection"
      if (knex) {
        await recordOverrun(knex, n, at).catch((e) => {
          failed = (e as Error)?.name ?? "error"
        })
      }
      if (failed) {
        logger.error(
          formatLog("checkout", "promotion.overrun_alert_failed", {
            promotion_id: n.promotion_id,
            reason: failed,
          })
        )
      }
    }
  }
}

const INSTALLED = Symbol.for("ac.promotion.honourPaidOverrun")

/** Patches the promotion module service once (idempotent). */
export function installPromotionOverrunHonour(serviceClass: {
  prototype: any
}): boolean {
  const proto = serviceClass?.prototype
  if (!proto || typeof proto.registerUsage !== "function") return false
  if (proto[INSTALLED]) return true
  proto.registerUsage = honourPaidOverrun(proto.registerUsage, (svc) =>
    containerReporter(svc?.__container__)
  )
  proto[INSTALLED] = true
  return true
}
