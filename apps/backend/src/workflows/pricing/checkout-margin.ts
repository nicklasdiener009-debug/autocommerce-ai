import {
  evaluateMarginFloor,
  type MarginFloorRefusal,
} from "../../lib/store-pricing/margin-floor"
import type { PriceFloorInput } from "../../lib/store-pricing/price-floor"
import { resolveCostSource } from "./cost-source"
import { log, openException, type Resolver } from "./store-prices"

/**
 * Margin floor at checkout start (B130-06), I/O part: derives each line's
 * cost inputs for the cart's store through the pricing cost source and, on a
 * breach, opens one owner-visible exception per store, variant and reason
 * (deduplicated while open; codes and ids only, no personal data). Outside a
 * store channel nothing is checked here (the P7 `undercuts_store` check
 * applies there).
 */
export async function checkCheckoutMarginFloor(
  container: Resolver,
  input: Pick<PriceFloorInput, "store" | "lines">,
  now: Date = new Date()
): Promise<MarginFloorRefusal | null> {
  const store = input.store
  if (!store || !input.lines?.length) return null
  const source = resolveCostSource(container)
  const refusal = await evaluateMarginFloor(
    input.lines,
    async (variant_id) =>
      (await source.derive(store, variant_id, undefined)).inputs,
    now
  )
  if (!refusal) return null
  const reason_code =
    refusal.reason === "cost_data_missing"
      ? "cost_data_missing"
      : "margin_below_minimum"
  log(container, "checkout.margin_floor_refused", {
    store_id: store.id,
    variant_id: refusal.variant_id,
    reason: refusal.reason,
    code: refusal.code,
  })
  await openException(container, {
    kind: "price_changed",
    severity: "high",
    store_id: store.id,
    subject_type: "variant",
    subject_id: refusal.variant_id,
    dedupe_key: `checkout_margin_floor:${reason_code}:${store.id}:${refusal.variant_id}`,
    reason_code,
    evidence: {
      variant_id: refusal.variant_id,
      reason: refusal.reason,
      code: refusal.code,
      margin_bp: refusal.margin_bp,
      floor_bp: refusal.floor_bp,
      label: "estimated",
    },
    responsible_role: "pricing_admin",
    recommended_action:
      reason_code === "cost_data_missing"
        ? "add_cost_data_or_unpublish_variant"
        : "review_cost_data_and_propose_compliant_price",
    retry_eligible: false,
    approval_required: false,
  })
  return refusal
}
