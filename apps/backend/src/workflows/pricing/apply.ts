import { resolveGovernance } from "../../lib/ops/governance-port"
import { PricingError } from "../../modules/pricing/errors"
import {
  PRICE_APPLY_ACTION,
  applyIdempotencyKey,
  applyParams,
  priceKey,
} from "../../modules/pricing/rules"
import type { HistoryEntry, Proposal } from "../../modules/pricing/service"
import type { Actor } from "./propose"
import {
  openException,
  pricingService,
  resolveStorePrices,
  withPriceLock,
  type Resolver,
} from "./store-prices"

/**
 * Governed apply of a price proposal (commerce-operations.md 7.3 and 6.1,
 * brief AG-012-02 item 2). Plain ordered steps in the app container:
 *
 * 1. governance `price.apply` with the parameters bound (store, variant,
 *    region, currency, expected current price, new price), immediately
 *    before the write; only `allow` continues;
 * 2. the proposal moves to `applying` (conditional update);
 * 3. under a lock on the price: the store price must still equal the
 *    expected one, else the proposal becomes `stale` and the answer is 409
 *    `price_changed`; then the write through the store_launch service;
 * 4. read back (verification), then one transaction appends `price_history`
 *    and marks the proposal `applied`; governance gets the outcome.
 *
 * A crash after step 2 leaves `applying`: the next apply of the same
 * proposal (same governance key, so the stored `allow` is returned) finds
 * the price either still at the expected value (writes it) or already at the
 * new value (records it). Orders are never touched: Medusa order lines keep
 * the price they were bought at.
 */
export async function applyProposal(
  container: Resolver,
  input: {
    store_id: string
    proposal_id: string
    actor: Actor
    approval_id?: string
  },
  now: () => Date = () => new Date()
): Promise<{ proposal: Proposal; history: HistoryEntry }> {
  const pricing = pricingService(container)
  const prices = resolveStorePrices(container)
  const p = await pricing.getProposal(input.store_id, input.proposal_id)
  if (p.status !== "proposed" && p.status !== "applying")
    throw new PricingError(
      "proposal_not_open",
      409,
      "the proposal is not open",
      {
        status: p.status,
      }
    )

  const governance = resolveGovernance(container)
  const key = applyIdempotencyKey(p.id)
  const auth = await governance.authorize({
    actor: input.actor,
    action: PRICE_APPLY_ACTION,
    store_id: p.store_id,
    market: p.market,
    resource: { type: "price_proposal", id: p.id },
    effect_mode: "live",
    params: applyParams(p),
    risk: p.preview.risk,
    data_observed_at: p.cost_observed_at.toISOString(),
    ...(input.approval_id ? { approval_id: input.approval_id } : {}),
    idempotency_key: key,
  })
  if (auth.decision === "deny")
    throw new PricingError(
      "governance_denied",
      403,
      "governance denied the price change",
      {
        reasons: auth.reasons,
        policy_version: auth.policy_version,
      }
    )
  if (auth.decision === "require_approval")
    throw new PricingError(
      "approval_required",
      403,
      "the price change needs an approval",
      {
        reasons: auth.reasons,
        approval_request_id: auth.approval_request_id,
        policy_version: auth.policy_version,
      }
    )

  await pricing.claimApply(p.store_id, p.id, {
    policy_version: auth.policy_version,
    approval_id: auth.approval_id ?? input.approval_id ?? null,
  })

  return withPriceLock(
    container,
    priceKey(p.store_id, p.variant_id, p.region_id),
    async () => {
      // Re-read inside the lock: a concurrent apply of this proposal may have finished.
      const live = await pricing.getProposal(p.store_id, p.id)
      if (live.status !== "applying")
        throw new PricingError(
          "proposal_not_open",
          409,
          "the proposal is not open",
          {
            status: live.status,
          }
        )
      const read = () => prices.read(p.store_id, p.variant_id, p.region_id)
      const before = await read()

      if (before !== p.proposed_minor) {
        if (before !== p.current_minor) {
          await pricing.markStale(p.store_id, p.id, before)
          await governance.confirm(
            { idempotency_key: key },
            { status: "failed" }
          )
          throw new PricingError(
            "price_changed",
            409,
            "the store price is no longer the expected one",
            {
              expected_minor: p.current_minor,
              current_minor: before,
            }
          )
        }
        try {
          await prices.write(
            p.store_id,
            p.variant_id,
            p.region_id,
            p.proposed_minor
          )
        } catch (e) {
          const after = await read().catch(() => undefined)
          if (after === p.current_minor) {
            // Certainly not written: the proposal stays open for another try.
            await pricing.releaseApply(p.store_id, p.id)
            await governance.confirm(
              { idempotency_key: key },
              { status: "failed" }
            )
            throw e
          }
          if (after !== p.proposed_minor) {
            await pricing.markStale(p.store_id, p.id, after ?? null)
            await governance.confirm(
              { idempotency_key: key },
              { status: "uncertain" }
            )
            await openException(container, {
              kind: "price_changed",
              severity: "high",
              store_id: p.store_id,
              subject_type: "price_proposal",
              subject_id: p.id,
              dedupe_key: `pricing:apply_uncertain:${p.id}`,
              reason_code: "price_write_uncertain",
              evidence: {
                variant_id: p.variant_id,
                region_id: p.region_id,
                expected_minor: p.current_minor,
                new_minor: p.proposed_minor,
                observed_minor: after ?? null,
              },
              responsible_role: "pricing_admin",
              recommended_action:
                "check the store price and correct it with a new proposal",
              retry_eligible: false,
              approval_required: false,
            })
            throw new PricingError(
              "price_write_uncertain",
              409,
              "the store price write could not be confirmed",
              {
                observed_minor: after ?? null,
              }
            )
          }
          // The write went through although the call failed: record it.
        }
      }

      const verified = await read()
      const verification =
        verified === p.proposed_minor ? "verified" : "mismatch"
      const result = await pricing.recordApplied({
        store_id: p.store_id,
        proposal_id: p.id,
        old_minor: p.current_minor,
        new_minor: p.proposed_minor,
        verified_minor: verified,
        verification,
        applied_by: input.actor.id,
        applied_at: now(),
      })
      await governance.confirm(
        { idempotency_key: key },
        { status: verification === "verified" ? "succeeded" : "uncertain" }
      )
      if (verification === "mismatch")
        await openException(container, {
          kind: "price_changed",
          severity: "high",
          store_id: p.store_id,
          subject_type: "price_history",
          subject_id: result.history.id,
          dedupe_key: `pricing:verify:${result.history.id}`,
          reason_code: "price_verification_mismatch",
          evidence: {
            variant_id: p.variant_id,
            region_id: p.region_id,
            new_minor: p.proposed_minor,
            verified_minor: verified,
          },
          responsible_role: "pricing_admin",
          recommended_action:
            "check the store price list; roll back or re-propose",
          retry_eligible: false,
          approval_required: false,
        })
      return result
    }
  )
}
