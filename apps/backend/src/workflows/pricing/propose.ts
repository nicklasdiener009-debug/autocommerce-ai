import { createHash } from "node:crypto"
import { recommendPrice } from "../../lib/pricing/recommend"
import { PricingError } from "../../modules/pricing/errors"
import {
  MAX_COST_CLOCK_SKEW_S,
  checkProposal,
  costMaxAgeS,
  inputsHash,
  marginAt,
  type CreateProposalBody,
} from "../../modules/pricing/rules"
import type { Proposal } from "../../modules/pricing/service"
import { resolveCostSource } from "./cost-source"
import {
  pricingService,
  resolveStorePrices,
  type Resolver,
} from "./store-prices"

/**
 * Price proposals (commerce-operations.md 7.3, brief AG-012-02 items 1 and
 * 3). A proposal is a preview only: nothing reaches a customer until the
 * governed apply. The current price and the last change come from the server
 * (Medusa and `price_history`), never from the caller.
 */

const digest = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32)

export type Actor = { type: "admin"; id: string }

/** Creates a proposal from `recommendPrice` or from an admin's price. */
export async function proposePrice(
  container: Resolver,
  body: CreateProposalBody,
  actor: Actor,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<{ proposal: Proposal; created: boolean }> {
  const prices = resolveStorePrices(container)
  const pricing = pricingService(container)
  const store = await prices.store(body.store_id)
  // SEC-W2-01: the inputs come from stored data, never from the request.
  const derived = await resolveCostSource(container).derive(
    store,
    body.variant_id,
    body.supplier_offer_id
  )
  const inputs = derived.inputs
  const costObservedAt = derived.cost_observed_at
  const observedS = Math.floor(
    (now.getTime() - costObservedAt.getTime()) / 1000
  )
  if (observedS < -MAX_COST_CLOCK_SKEW_S)
    throw new PricingError(
      "cost_observed_in_future",
      409,
      "the supplier cost's observation time is in the future"
    )
  if (observedS > costMaxAgeS(env))
    throw new PricingError("cost_stale", 409, "the cost data is too old", {
      cost_observed_at: costObservedAt.toISOString(),
      max_age_s: costMaxAgeS(env),
    })
  const m = inputs.cost_model

  const current = await prices.read(store.id, body.variant_id, body.region_id)
  if (current === null)
    throw new PricingError(
      "store_price_missing",
      409,
      "the variant has no store price to change"
    )
  const last = await pricing.latestHistory(
    store.id,
    body.variant_id,
    body.region_id
  )

  let proposed: number
  const extra: string[] = []
  if (body.mode === "recommendation") {
    const { recommendation } = marginAt(inputs, current, now)
    // The cooldown uses the server's last change, so recompute with it.
    const rec = recommendPrice(m, current, inputs.rule_set, {
      ...inputs.evidence,
      now: now.toISOString(),
      last_change_at: last ? last.applied_at.toISOString() : null,
    })
    if (rec.proposed_minor === null)
      throw new PricingError(
        "no_price_proposed",
        409,
        "the rules give no price change",
        {
          reason_codes: rec.reason_codes,
          current_minor: current,
          current_margin_bp: recommendation.current_margin_bp,
          required_price_minor: rec.required_price_minor,
        }
      )
    proposed = rec.proposed_minor
    extra.push(...rec.reason_codes)
  } else {
    proposed = body.proposed_minor as number
  }

  const check = checkProposal({
    source: body.mode,
    inputs,
    current_minor: current,
    proposed_minor: proposed,
    last_change_at: last?.applied_at ?? null,
    cost_observed_at: costObservedAt.toISOString(),
    now,
    extra_reasons: extra,
  })
  if (!check.ok)
    throw new PricingError(check.code, 409, "the price breaks a pricing rule", {
      reason_codes: check.reason_codes,
      preview: check.preview,
    })

  return pricing.createProposal({
    store_id: store.id,
    variant_id: body.variant_id,
    region_id: body.region_id,
    currency: store.currency,
    market: store.market,
    current_minor: current,
    proposed_minor: proposed,
    source: body.mode,
    reason_code:
      body.mode === "admin" ? (body.reason_code as string) : "recommend_v1",
    preview: check.preview,
    inputs,
    cost_observed_at: costObservedAt,
    rollback_of_history_id: null,
    idempotency_key:
      body.idempotency_key ??
      `${store.id}:${digest({
        body,
        current,
        last: last?.id ?? null,
        inputs: inputsHash(inputs, costObservedAt),
      })}`,
    created_by: actor.id,
  })
}

/**
 * Rollback (item 3): a new proposal back to the old price of the newest
 * change of a price, checked with the cost data of the proposal that made the
 * change (margin and bounds; not step limit, cooldown or cost age, so a
 * rollback stays available as a safety valve). History is never edited. Repeating the request while the price is unchanged returns the
 * same proposal.
 */
export async function proposeRollback(
  container: Resolver,
  input: { store_id: string; history_id: string },
  actor: Actor,
  now: Date = new Date()
): Promise<{ proposal: Proposal; created: boolean }> {
  const prices = resolveStorePrices(container)
  const pricing = pricingService(container)
  const entry = await pricing.getHistory(input.store_id, input.history_id)
  // Only the newest change of a price can be rolled back: an older entry's
  // old price was never "the price before" the later changes (IR-W2-03).
  const head = await pricing.latestHistory(
    entry.store_id,
    entry.variant_id,
    entry.region_id
  )
  if (head?.id !== entry.id)
    throw new PricingError(
      "rollback_not_head",
      409,
      "only the newest change of a price can be rolled back",
      { head_history_id: head?.id ?? null }
    )
  const origin = await pricing.getProposal(input.store_id, entry.proposal_id)
  const store = await prices.store(entry.store_id)
  const current = await prices.read(
    entry.store_id,
    entry.variant_id,
    entry.region_id
  )
  if (current === null)
    throw new PricingError(
      "store_price_missing",
      409,
      "the variant has no store price to change"
    )
  if (current === entry.old_minor)
    throw new PricingError(
      "nothing_to_roll_back",
      409,
      "the store price already is the entry's old price"
    )
  const check = checkProposal({
    source: "rollback",
    inputs: origin.inputs,
    current_minor: current,
    proposed_minor: entry.old_minor,
    last_change_at: null,
    cost_observed_at: origin.cost_observed_at.toISOString(),
    now,
    extra_reasons: ["rollback"],
  })
  if (!check.ok)
    throw new PricingError(
      check.code,
      409,
      "the old price breaks a pricing rule",
      {
        reason_codes: check.reason_codes,
        preview: check.preview,
      }
    )
  return pricing.createProposal({
    store_id: entry.store_id,
    variant_id: entry.variant_id,
    region_id: entry.region_id,
    currency: store.currency,
    market: store.market,
    current_minor: current,
    proposed_minor: entry.old_minor,
    source: "rollback",
    reason_code: "rollback",
    preview: check.preview,
    inputs: origin.inputs,
    cost_observed_at: origin.cost_observed_at,
    rollback_of_history_id: entry.id,
    idempotency_key: `${entry.store_id}:rollback:${entry.id}:${current}`,
    created_by: actor.id,
  })
}

/**
 * Live preview of a stored proposal: the store price now and whether an
 * apply would meet the expected price (a dry run; nothing is written), and
 * the approver's view (SEC-W2-01): old and new price with their margins, the
 * rule results, the cost age and the hash governance binds the approval to.
 */
export async function previewProposal(
  container: Resolver,
  store_id: string,
  id: string,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
) {
  const pricing = pricingService(container)
  const proposal = await pricing.getProposal(store_id, id)
  const now_minor = await resolveStorePrices(container).read(
    proposal.store_id,
    proposal.variant_id,
    proposal.region_id
  )
  const pv = proposal.preview
  return {
    proposal,
    current_minor_now: now_minor,
    would_conflict:
      proposal.status === "proposed" && now_minor !== proposal.current_minor,
    approval_view: {
      old_minor: pv.old_minor,
      new_minor: pv.new_minor,
      currency: proposal.currency,
      old_margin_bp: pv.old_margin_bp,
      new_margin_bp: pv.new_margin_bp,
      min_margin_bp: pv.min_margin_bp,
      rule_set_version: pv.rule_set_version,
      rule_results: pv.rule_results ?? [],
      cost_observed_at: proposal.cost_observed_at.toISOString(),
      cost_age_s: Math.floor(
        (now.getTime() - proposal.cost_observed_at.getTime()) / 1000
      ),
      cost_max_age_s: costMaxAgeS(env),
      cost_sources: proposal.inputs.sources ?? null,
      inputs_hash: inputsHash(proposal.inputs, proposal.cost_observed_at),
      label: pv.label,
    },
  }
}
