import {
  resolveGovernance,
  type GovernancePort,
} from "../../lib/ops/governance-port"
import type { OpenExceptionInput } from "../../lib/ops/exception-port"
import { PricingError } from "../../modules/pricing/errors"
import {
  PRICE_APPLY_ACTION,
  applyIdempotencyKey,
  applyParams,
  costMaxAgeS,
  inputsHash,
  priceKey,
} from "../../modules/pricing/rules"
import type { HistoryEntry, Proposal } from "../../modules/pricing/service"
import type { Actor } from "./propose"
import { resolveCostSource } from "./cost-source"
import {
  openException,
  pricingService,
  resolveStorePrices,
  PRICE_CHANGED,
  withPriceLock,
  type Resolver,
} from "./store-prices"

/**
 * Governed apply of a price proposal (commerce-operations.md 7.3 and 6.1,
 * brief AG-012-02 item 2; review IR-W2-03). Plain ordered steps in the app
 * container:
 *
 * 1. A proposal left `applying` by an earlier attempt is finished first,
 *    under the price lock and without a new authorization: already written
 *    -> recorded; not written -> the attempt is released (attempt + 1) and
 *    this call continues as a new attempt; anything else -> `stale`.
 * 2. Cost data older than `PRICING_COST_MAX_AGE_S` -> 409 `cost_stale`
 *    (rollbacks are exempt: they restore a price that was live).
 * 3. Governance `price.apply` with the parameters bound, key
 *    `price.apply:<id>:<attempt>` (unique per attempt, so a retry after a
 *    failed attempt is evaluated afresh: pauses, autonomy, approvals); only
 *    `allow` continues.
 * 4. The attempt claims the proposal (`applying`).
 * 5. Under the price lock: compare-and-set from the pricing side. The store
 *    price is read immediately before the write and must equal the
 *    proposal's from-price, else 409 `price_changed_since_proposal`
 *    (proposal `stale`, governance `failed`). Then the write through the
 *    store_launch compare-and-set (`setStorePriceIfUnchanged`, one
 *    conditional UPDATE ... WHERE amount = from-price), so a writer that
 *    lands after the re-read is never overwritten: the write answers the
 *    same 409 (AG-012-02d). Then read back, history + `applied` in one
 *    transaction, governance outcome.
 *
 * Orders are never touched: Medusa order lines keep their bought price.
 */

type Ctx = {
  container: Resolver
  governance: GovernancePort
  actor: Actor
  now: () => Date
}

const exception = (
  p: Proposal,
  over: Pick<
    OpenExceptionInput,
    "subject_type" | "subject_id" | "dedupe_key" | "reason_code" | "evidence"
  > &
    Partial<OpenExceptionInput>
): OpenExceptionInput => ({
  kind: "price_changed",
  severity: "high",
  store_id: p.store_id,
  responsible_role: "pricing_admin",
  recommended_action:
    "check the store price and the pricing history; correct it with a new proposal",
  retry_eligible: false,
  approval_required: false,
  ...over,
})

/**
 * Records a written and read-back price. When recording fails after the
 * write (database error, chain conflict), governance gets `uncertain`, an
 * exception (`price_apply_inconsistent`) is opened and the error is
 * rethrown; the proposal stays `applying` and the next apply records it.
 */
async function record(
  ctx: Ctx,
  p: Proposal,
  key: string,
  verified: number | null
): Promise<{ proposal: Proposal; history: HistoryEntry }> {
  const pricing = pricingService(ctx.container)
  const verification = verified === p.proposed_minor ? "verified" : "mismatch"
  let result: { proposal: Proposal; history: HistoryEntry }
  try {
    result = await pricing.recordApplied({
      store_id: p.store_id,
      proposal_id: p.id,
      old_minor: p.current_minor,
      new_minor: p.proposed_minor,
      verified_minor: verified,
      verification,
      applied_by: ctx.actor.id,
      applied_at: ctx.now(),
    })
  } catch (e) {
    await ctx.governance.confirm(
      { idempotency_key: key },
      { status: "uncertain" }
    )
    await openException(
      ctx.container,
      exception(p, {
        subject_type: "price_proposal",
        subject_id: p.id,
        dedupe_key: `pricing:apply_inconsistent:${p.id}`,
        reason_code: "price_apply_inconsistent",
        evidence: {
          variant_id: p.variant_id,
          region_id: p.region_id,
          new_minor: p.proposed_minor,
          verified_minor: verified,
          error_code: (e as { code?: string })?.code ?? "unknown",
        },
        recommended_action:
          "the price is written but not recorded; apply the proposal again to record it",
      })
    )
    throw e
  }
  await ctx.governance.confirm(
    { idempotency_key: key },
    { status: verification === "verified" ? "succeeded" : "uncertain" }
  )
  if (verification === "mismatch")
    await openException(
      ctx.container,
      exception(p, {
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
        recommended_action:
          "check the store price list; roll back or re-propose",
      })
    )
  return result
}

async function uncertain(
  ctx: Ctx,
  p: Proposal,
  key: string,
  observed: number | null
): Promise<never> {
  await pricingService(ctx.container).markStale(p.store_id, p.id, observed)
  await ctx.governance.confirm(
    { idempotency_key: key },
    { status: "uncertain" }
  )
  await openException(
    ctx.container,
    exception(p, {
      subject_type: "price_proposal",
      subject_id: p.id,
      dedupe_key: `pricing:apply_uncertain:${p.id}`,
      reason_code: "price_write_uncertain",
      evidence: {
        variant_id: p.variant_id,
        region_id: p.region_id,
        expected_minor: p.current_minor,
        new_minor: p.proposed_minor,
        observed_minor: observed,
      },
    })
  )
  throw new PricingError(
    "price_write_uncertain",
    409,
    "the store price write could not be confirmed",
    { observed_minor: observed }
  )
}

const notOpen = (status: string) =>
  new PricingError("proposal_not_open", 409, "the proposal is not open", {
    status,
  })

/**
 * Step 1: finishes or releases the attempt that left a proposal `applying`.
 * Returns the result when the price was already written, null when the
 * attempt was released and the caller should start a new one.
 */
async function finishClaim(
  ctx: Ctx,
  p: Proposal
): Promise<{ proposal: Proposal; history: HistoryEntry } | null> {
  const pricing = pricingService(ctx.container)
  const prices = resolveStorePrices(ctx.container)
  return withPriceLock(
    ctx.container,
    priceKey(p.store_id, p.variant_id, p.region_id),
    async () => {
      const live = await pricing.getProposal(p.store_id, p.id)
      if (live.status !== "applying") throw notOpen(live.status)
      const key = applyIdempotencyKey(live.id, live.apply_attempt)
      const current = await prices.read(
        live.store_id,
        live.variant_id,
        live.region_id
      )
      if (current === live.proposed_minor)
        return record(ctx, live, key, current)
      if (current === live.current_minor) {
        await pricing.releaseApply(live.store_id, live.id)
        await ctx.governance.confirm(
          { idempotency_key: key },
          { status: "failed" }
        )
        return null
      }
      return uncertain(ctx, live, key, current)
    }
  )
}

export async function applyProposal(
  container: Resolver,
  input: {
    store_id: string
    proposal_id: string
    actor: Actor
    approval_id?: string
  },
  now: () => Date = () => new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<{ proposal: Proposal; history: HistoryEntry }> {
  const pricing = pricingService(container)
  const prices = resolveStorePrices(container)
  const ctx: Ctx = {
    container,
    governance: resolveGovernance(container),
    actor: input.actor,
    now,
  }
  let p = await pricing.getProposal(input.store_id, input.proposal_id)
  if (p.status === "applying") {
    const done = await finishClaim(ctx, p)
    if (done) return done
    p = await pricing.getProposal(input.store_id, input.proposal_id)
  }
  if (p.status !== "proposed") throw notOpen(p.status)

  // Step 2: cost freshness (rollbacks exempt).
  const maxAge = costMaxAgeS(env)
  const ageS = Math.floor(
    (now().getTime() - p.cost_observed_at.getTime()) / 1000
  )
  if (p.source !== "rollback" && ageS > maxAge)
    throw new PricingError(
      "cost_stale",
      409,
      "the proposal's cost data is too old",
      { cost_observed_at: p.cost_observed_at.toISOString(), max_age_s: maxAge }
    )

  // The store's currency must still be the proposal's (IR-W2-16 F6).
  const store = await prices.store(p.store_id)
  if (store.currency !== p.currency)
    throw new PricingError(
      "currency_changed",
      409,
      "the store's currency differs from the proposal's",
      { proposal_currency: p.currency, store_currency: store.currency }
    )

  // IR-W2-16 F5: re-derive the inputs; a cost or cost profile that changed
  // since the proposal needs a new proposal (rollbacks exempt).
  if (p.source !== "rollback") {
    const again = await resolveCostSource(ctx.container).derive(
      store,
      p.variant_id,
      p.inputs.sources?.supplier_offer_id
    )
    if (
      inputsHash(again.inputs, again.cost_observed_at) !==
      inputsHash(p.inputs, p.cost_observed_at)
    )
      throw new PricingError(
        "cost_changed_since_proposal",
        409,
        "the supplier cost or cost profile changed since the proposal",
        { proposal_id: p.id }
      )
  }

  // Step 3: governance, one key per attempt. The attempt number is taken
  // before authorize, so a stored allow is never replayed (IR-W2-16 F1).
  const attempt = await pricing.beginAttempt(p.store_id, p.id)
  p = { ...p, apply_attempt: attempt }
  const key = applyIdempotencyKey(p.id, attempt)
  const auth = await ctx.governance.authorize({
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
      { reasons: auth.reasons, policy_version: auth.policy_version }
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

  // Step 4: claim this attempt.
  await pricing.claimApply(p.store_id, p.id, p.apply_attempt, {
    policy_version: auth.policy_version,
    // Only an approval governance checked is stored (SEC-0915-29).
    approval_id: auth.approval_id ?? null,
    claimed_by: input.actor.id,
  })

  // Step 5: compare-and-set and write under the price lock.
  return withPriceLock(
    container,
    priceKey(p.store_id, p.variant_id, p.region_id),
    async () => {
      // Re-read inside the lock: a concurrent apply of this attempt may have finished.
      const live = await pricing.getProposal(p.store_id, p.id)
      if (live.status !== "applying" || live.apply_attempt !== p.apply_attempt)
        throw notOpen(live.status)
      const read = () => prices.read(p.store_id, p.variant_id, p.region_id)

      // A rollback applies only while its history entry is still the newest
      // change of the price (IR-W2-34 F3; contract 13 lists it at apply).
      if (p.source === "rollback") {
        const head = await pricing.latestHistory(
          p.store_id,
          p.variant_id,
          p.region_id
        )
        if (head?.id !== p.rollback_of_history_id) {
          await pricing.markStale(p.store_id, p.id, await read())
          await ctx.governance.confirm(
            { idempotency_key: key },
            { status: "failed" }
          )
          throw new PricingError(
            "rollback_not_head",
            409,
            "only the newest change of a price can be rolled back",
            { head_history_id: head?.id ?? null }
          )
        }
      }

      // Not written: the proposal is stale and the attempt failed.
      const changed = async (current: number | null) => {
        await pricing.markStale(p.store_id, p.id, current)
        await ctx.governance.confirm(
          { idempotency_key: key },
          { status: "failed" }
        )
        return new PricingError(
          PRICE_CHANGED,
          409,
          "the store price is no longer the price the proposal started from",
          { expected_minor: p.current_minor, current_minor: current }
        )
      }

      const before = await read()
      if (before !== p.current_minor) throw await changed(before)
      try {
        // Compare-and-set in the database (AG-012-02d): the write happens
        // only if the price still is `current_minor`, so a writer between
        // this re-read and the write cannot be overwritten.
        await prices.write(
          p.store_id,
          p.variant_id,
          p.region_id,
          p.proposed_minor,
          p.current_minor
        )
      } catch (e) {
        if ((e as { code?: string })?.code === PRICE_CHANGED)
          throw await changed(await read().catch(() => null))
        const after = await read().catch(() => null)
        if (after === p.current_minor) {
          // Certainly not written: release the attempt; a retry is a new attempt.
          await pricing.releaseApply(p.store_id, p.id)
          await ctx.governance.confirm(
            { idempotency_key: key },
            { status: "failed" }
          )
          throw e
        }
        if (after !== p.proposed_minor) return uncertain(ctx, p, key, after)
        // The write went through although the call failed: record it.
      }
      return record(ctx, p, key, await read())
    }
  )
}
