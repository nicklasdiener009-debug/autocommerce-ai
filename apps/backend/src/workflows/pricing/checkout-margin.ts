import {
  evaluateMarginFloor,
  type MarginFloorRefusal,
  type MarginLine,
} from "../../lib/store-pricing/margin-floor"
import type { PriceFloorInput } from "../../lib/store-pricing/price-floor"
import { NO_STORE_REF, resolveCostSource } from "./cost-source"
import {
  log,
  openException,
  type Resolver,
  type StoreRef,
} from "./store-prices"

/**
 * Margin floor on every order-creation path (B130-06, B140-08), I/O part:
 * derives each line's cost inputs through the pricing cost source and, on a
 * breach, opens one owner-visible exception per store, variant and reason
 * (deduplicated while open; codes and ids only, no personal data).
 *
 * - In a store channel the line is judged on that store's cost data.
 * - Outside a store channel (demo or new channel, no channel, an admin draft
 *   order) the line must keep the floor on the cost data of every store that
 *   sells the variant (`sellers`): the floor does not depend on the entry
 *   path (ledger DEC 04:32Z). A variant no store sells is judged on
 *   NO_STORE_REF, which has no cost data, so it is a `cost_data_missing`
 *   breach (missing cost = breach, 23:51Z); that one is only logged, since
 *   an exception needs a store.
 *
 * `path` names the caller in logs and in the exception dedupe key.
 */
export type MarginFloorPath = "checkout" | "draft_order"

export async function checkCheckoutMarginFloor(
  container: Resolver,
  input: Pick<PriceFloorInput, "store" | "lines" | "sellers">,
  now: Date = new Date(),
  path: MarginFloorPath = "checkout"
): Promise<MarginFloorRefusal | null> {
  if (!input.lines?.length) return null
  const source = resolveCostSource(container)
  const judge = async (store: StoreRef, lines: readonly MarginLine[]) => {
    const refusal = await evaluateMarginFloor(
      lines,
      async (variant_id) =>
        (await source.derive(store, variant_id, undefined)).inputs,
      now
    )
    if (refusal) {
      if (store.id === NO_STORE_REF.id)
        // Only logged: an owner exception needs a store.
        log(container, `${path}.margin_floor_refused`, {
          store_id: null,
          variant_id: refusal.variant_id,
          reason: refusal.reason,
          code: refusal.code,
        })
      else await report(container, store, refusal, path)
    }
    return refusal
  }

  if (input.store) return judge(input.store, input.lines)

  // Outside a store channel: group the lines by selling store; a variant no
  // store sells is judged on NO_STORE_REF, which has no cost data.
  const byStore = new Map<string, { store: StoreRef; lines: MarginLine[] }>()
  for (const line of input.lines) {
    const sellers = input.sellers?.get(line.variant_id)
    for (const store of sellers?.length ? sellers : [NO_STORE_REF]) {
      const g = byStore.get(store.id) ?? { store, lines: [] }
      g.lines.push(line)
      byStore.set(store.id, g)
    }
  }
  for (const { store, lines } of byStore.values()) {
    const refusal = await judge(store, lines)
    if (refusal) return refusal
  }
  return null
}

async function report(
  container: Resolver,
  store: StoreRef,
  refusal: MarginFloorRefusal,
  path: MarginFloorPath
) {
  const reason_code =
    refusal.reason === "cost_data_missing"
      ? "cost_data_missing"
      : "margin_below_minimum"
  log(container, `${path}.margin_floor_refused`, {
    store_id: store.id,
    variant_id: refusal.variant_id,
    reason: refusal.reason,
    code: refusal.code,
  })
  // The store-cart key stays as B130-06 shipped it (open exceptions dedupe).
  const prefix =
    path === "checkout" ? "checkout_margin_floor" : `${path}_margin_floor`
  await openException(container, {
    kind: "price_changed",
    severity: "high",
    store_id: store.id,
    subject_type: "variant",
    subject_id: refusal.variant_id,
    dedupe_key: `${prefix}:${reason_code}:${store.id}:${refusal.variant_id}`,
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
}
