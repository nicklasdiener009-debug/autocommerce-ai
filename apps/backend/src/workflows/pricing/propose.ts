import { createHash } from "node:crypto"
import { recommendPrice } from "../../lib/pricing/recommend"
import { PricingError } from "../../modules/pricing/errors"
import {
  checkProposal,
  marginAt,
  type CreateProposalBody,
  type ProposalInputs,
} from "../../modules/pricing/rules"
import type { Proposal } from "../../modules/pricing/service"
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
  now: Date = new Date()
): Promise<{ proposal: Proposal; created: boolean }> {
  const prices = resolveStorePrices(container)
  const pricing = pricingService(container)
  const store = await prices.store(body.store_id)
  const inputs = body.inputs as ProposalInputs
  const m = inputs.cost_model
  if (m.store_id !== store.id || m.variant_id !== body.variant_id)
    throw new PricingError(
      "invalid_request",
      400,
      "the cost model belongs to another store or variant"
    )
  if (m.currency !== store.currency || m.market !== store.market)
    throw new PricingError(
      "invalid_request",
      400,
      "the cost model's currency or market differs from the store's"
    )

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
    cost_observed_at: body.cost_observed_at,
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
    cost_observed_at: new Date(body.cost_observed_at),
    rollback_of_history_id: null,
    idempotency_key:
      body.idempotency_key ??
      `${store.id}:${digest({ body, current, last: last?.id ?? null })}`,
    created_by: actor.id,
  })
}

/**
 * Rollback (item 3): a new proposal back to the entry's old price, checked
 * with the cost data of the proposal that made the change. History is never
 * edited. Repeating the request while the price is unchanged returns the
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
 * apply would meet the expected price (a dry run; nothing is written).
 */
export async function previewProposal(
  container: Resolver,
  store_id: string,
  id: string
) {
  const pricing = pricingService(container)
  const proposal = await pricing.getProposal(store_id, id)
  const now_minor = await resolveStorePrices(container).read(
    proposal.store_id,
    proposal.variant_id,
    proposal.region_id
  )
  return {
    proposal,
    current_minor_now: now_minor,
    would_conflict:
      proposal.status === "proposed" && now_minor !== proposal.current_minor,
  }
}
