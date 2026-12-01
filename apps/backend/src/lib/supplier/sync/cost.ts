import {
  EXTERNAL_RECORD_ID,
  type ApplyResult,
  type CostObservation,
  type CostSync,
  type Money,
  type SupplierId,
} from "../contract"
import {
  commitIsolated,
  EMPTY_COMMIT,
  groupBy,
  keyFor,
  payloadText,
  selectNewest,
  setResult,
  absentOffers,
  snapshotKey,
  type Candidate,
} from "./batch"
import { freshness, isoOrNull, toStored, type OrderKey } from "./ordering"
import {
  DEFAULT_COST_MAX_AGE_MINUTES,
  DEFAULT_PRICE_ALERT_THRESHOLD_BP,
  SyncError,
  type AlertInput,
  type AlertRow,
  type AlertType,
  type AckWrite,
  type OfferCommit,
  type OfferRow,
  type PendingCost,
  type SupplierSettings,
  ownedBySupplier,
  type CostSyncDeps,
} from "./ports"

/**
 * Supplier cost synchronisation (supplier-pipeline.md section 9). Writes
 * only `supplier_offer` cost fields, `supplier_cost_history` and
 * `supplier_price_alert`. Never Medusa prices, stock or publication: this
 * file has no Medusa dependency at all. Amounts are integer minor units
 * held as decimal strings and compared as `bigint`; JS numbers are never
 * used for money.
 */

/** Minor digits per currency; anything not listed uses 2. */
const MINOR_DIGITS: Record<string, number> = {
  EUR: 2,
  JPY: 0,
  KRW: 0,
  CHF: 2,
  GBP: 2,
  USD: 2,
}
const AMOUNT = /^[1-9][0-9]{0,17}$/
const CURRENCY = /^[A-Z]{3}$/
/** Upper bound per unit in major units (contract 6.3). */
const MAX_MAJOR = 10_000_000n

/** The contract's options (v1.2: `feed_generated_at`, `run_started_at`). */
export type CostApplyOptions = Parameters<CostSync["applyCosts"]>[2]

export type ValidCost = {
  currency: string
  amount_minor: string
  includes_vat: boolean
  rrp: Money | null
  observed_at: string
  source_updated_at: string | null
}

export function allowedCurrencies(
  supplier: Pick<SupplierSettings, "currencies">
): Set<string> {
  return new Set([
    "EUR",
    ...supplier.currencies.filter((c) => CURRENCY.test(c)),
  ])
}

/** Validates a money value; returns the code on failure. Pure. */
export function checkMoney(m: unknown, allowed: Set<string>): string | null {
  if (!m || typeof m !== "object") return "invalid_amount"
  const { currency, amount_minor } = m as Money
  if (
    typeof currency !== "string" ||
    !CURRENCY.test(currency) ||
    !allowed.has(currency)
  ) {
    return "invalid_currency"
  }
  if (typeof amount_minor !== "string" || !AMOUNT.test(amount_minor))
    return "invalid_amount"
  const max = MAX_MAJOR * 10n ** BigInt(MINOR_DIGITS[currency] ?? 2)
  return BigInt(amount_minor) > max ? "invalid_amount" : null
}

export function validateCost(
  supplier: Pick<SupplierSettings, "id" | "currencies">,
  obs: CostObservation
): { ok: true; value: ValidCost } | { ok: false; code: string } {
  if (obs.supplier_id !== supplier.id)
    return { ok: false, code: "supplier_mismatch" }
  if (
    typeof obs.external_variant_id !== "string" ||
    !EXTERNAL_RECORD_ID.test(obs.external_variant_id)
  ) {
    return { ok: false, code: "invalid_identifier" }
  }
  const observed_at = isoOrNull(obs.observed_at)
  if (!observed_at) return { ok: false, code: "invalid_timestamp" }
  let source_updated_at: string | null = null
  if (obs.source_updated_at !== undefined) {
    source_updated_at = isoOrNull(obs.source_updated_at)
    if (!source_updated_at) return { ok: false, code: "invalid_timestamp" }
  }
  const allowed = allowedCurrencies(supplier)
  const bad = checkMoney(obs.cost, allowed)
  if (bad) return { ok: false, code: bad }
  if (typeof obs.cost_includes_vat !== "boolean")
    return { ok: false, code: "invalid_vat_flag" }
  let rrp: Money | null = null
  if (obs.rrp !== undefined && obs.rrp !== null) {
    if (checkMoney(obs.rrp, allowed)) return { ok: false, code: "invalid_rrp" }
    rrp = { currency: obs.rrp.currency, amount_minor: obs.rrp.amount_minor }
  }
  return {
    ok: true,
    value: {
      currency: obs.cost.currency,
      amount_minor: obs.cost.amount_minor,
      includes_vat: obs.cost_includes_vat,
      rrp,
      observed_at,
      source_updated_at,
    },
  }
}

/** Change in basis points, truncated toward zero, as an integer string. */
export function changeBp(oldMinor: string, newMinor: string): string {
  const o = BigInt(oldMinor)
  return (((BigInt(newMinor) - o) * 10000n) / o).toString()
}

function absBig(s: string): bigint {
  const b = BigInt(s)
  return b < 0n ? -b : b
}

export type AckDecision = "accept" | "reject"
export type AckResult = {
  alert_id: string
  resolution: "accepted" | "rejected" | "superseded" | "noted"
  /** The pending cost became the current cost. */
  applied: boolean
}

export type CostSyncService = CostSync & {
  applyCosts(
    supplierId: SupplierId,
    observations: CostObservation[],
    opts: CostApplyOptions
  ): Promise<ApplyResult[]>
  /** Operator decision on an alert (admin route of AG-004-06). */
  acknowledgeAlert(
    alertId: string,
    decision: AckDecision,
    actor: string
  ): Promise<AckResult>
}

type Cand = Candidate<{ obs: CostObservation; v: ValidCost }>

export function createCostSync(deps: CostSyncDeps): CostSyncService {
  const now = deps.now ?? (() => new Date())

  async function supplierOf(id: SupplierId) {
    const s = await deps.suppliers.getSupplier(id)
    if (!s) throw new SyncError("supplier_not_found", "supplier not registered")
    return s
  }

  async function applyCosts(
    supplierId: SupplierId,
    observations: CostObservation[],
    opts: CostApplyOptions
  ): Promise<ApplyResult[]> {
    const supplier = await supplierOf(supplierId)
    if (!observations.length && !supplier.mapping.empty_feed_valid) {
      throw new SyncError("empty_feed", "empty price feed")
    }
    const mode = supplier.mapping.ordering
    const threshold = BigInt(
      supplier.mapping.price_alert_threshold_bp ??
        DEFAULT_PRICE_ALERT_THRESHOLD_BP
    )
    const at = now()
    const results: ApplyResult[] = new Array(observations.length)

    const cands: Cand[] = []
    const invalidById = new Map<string, { index: number; code: string }[]>()
    observations.forEach((obs, index) => {
      const id =
        typeof obs?.external_variant_id === "string"
          ? obs.external_variant_id
          : ""
      const valid = validateCost(supplier, obs)
      if (!valid.ok) {
        setResult(results, index, id, "rejected", valid.code)
        if (
          id &&
          EXTERNAL_RECORD_ID.test(id) &&
          obs.supplier_id === supplierId
        ) {
          invalidById.set(id, [
            ...(invalidById.get(id) ?? []),
            { index, code: valid.code },
          ])
        }
        return
      }
      const key = keyFor(mode, obs, {
        feed_generated_at: opts.feed_generated_at,
        run_started_at: opts.run_started_at,
        now: at,
      })
      if (!key.ok) return setResult(results, index, id, "rejected", key.code)
      cands.push({
        index,
        obs: { obs, v: valid.value },
        key: key.key,
        payload: costPayload(valid.value),
      })
    })

    if (mode === "arrival" && cands.length) {
      const newest = await deps.store.maxOrderAt(supplierId, "cost")
      const runAt = (cands[0].key as Extract<OrderKey, { kind: "time" }>).at
      if (newest && Date.parse(runAt) < Date.parse(newest)) {
        for (const c of cands)
          setResult(
            results,
            c.index,
            c.obs.obs.external_variant_id,
            "stale_update",
            "stale_run"
          )
        return results
      }
    }

    const groups = groupBy(cands, (c) => c.obs.obs.external_variant_id)
    // Variants that only had invalid observations still get a cost_invalid flag.
    const invalidOnly = [...invalidById.keys()].filter((id) => !groups.has(id))
    const ids = [...new Set([...groups.keys(), ...invalidOnly])]
    const links = ids.length
      ? await deps.links.findVariantLinks(supplierId, ids)
      : []
    const linkById = new Map(
      links.filter((l) => l.variant_id).map((l) => [l.external_variant_id, l])
    )
    for (const id of groups.keys()) {
      if (!linkById.has(id))
        for (const c of groups.get(id)!)
          setResult(results, c.index, id, "not_linked")
    }
    // Only products of the supplier's own `sup-<id>` source (contract v1.3):
    // a link to a seed, admin or operator-import product stores nothing.
    const variants = linkById.size
      ? await deps.owners.loadVariants(
          [...linkById.values()].map((l) => l.variant_id!)
        )
      : new Map()
    for (const [id, link] of [...linkById]) {
      const v = variants.get(link.variant_id!)
      const refuse = !v
        ? (["not_linked", "variant_missing"] as const)
        : !ownedBySupplier(supplierId, v.product_external_id)
          ? (["rejected", "not_owned"] as const)
          : null
      if (!refuse) continue
      linkById.delete(id)
      for (const c of groups.get(id) ?? [])
        setResult(results, c.index, id, refuse[0], refuse[1])
    }
    const linkedIds = ids.filter((id) => linkById.has(id))
    const offers = linkedIds.length
      ? await deps.store.ensureOffers(
          linkedIds.map((id) => ({
            supplier_id: supplierId,
            external_variant_id: id,
            variant_id: linkById.get(id)!.variant_id,
            product_id: linkById.get(id)!.product_id,
          }))
        )
      : []
    const offerById = new Map(offers.map((o) => [o.external_variant_id, o]))
    const openAlerts = offers.length
      ? await deps.store.listOpenAlerts(offers.map((o) => o.id))
      : []
    const alertsByOffer = groupBy(openAlerts, (a) => a.offer_id)

    type Item = {
      commit: OfferCommit
      index: number | null
      id: string
      outcome: ApplyResult["outcome"]
      code?: string
    }
    const items: Item[] = []

    for (const id of linkedIds) {
      const offer = offerById.get(id)
      const alerts = (offer && alertsByOffer.get(offer.id)) || []
      if (!offer) {
        for (const c of groups.get(id) ?? [])
          setResult(results, c.index, id, "failed", "offer_missing")
        continue
      }
      if (!groups.has(id)) {
        // Only invalid observations: keep the current cost, flag it.
        const first = invalidById.get(id)![0]
        const commit = EMPTY_COMMIT()
        commit.offers.push({ id: offer.id, cost_status: "invalid" })
        if (!alerts.some((a) => a.type === "cost_invalid")) {
          commit.alerts_create.push(
            flagAlert(offer, "cost_invalid", first.code, opts.run_id)
          )
        }
        items.push({
          commit,
          index: first.index,
          id,
          outcome: "rejected",
          code: first.code,
        })
        continue
      }
      const sel = selectNewest(groups.get(id)!)
      for (const c of sel.duplicates)
        setResult(results, c.index, id, "unchanged", "duplicate_in_batch")
      for (const c of sel.superseded)
        setResult(results, c.index, id, "stale_update", "superseded_in_batch")
      const w = sel.winner
      const f = freshness(mode, w.key, {
        sequence: offer.cost_source_sequence,
        at: offer.cost_order_at,
      })
      const pendingAlert = alerts.find((a) => a.pending)
      if (f === "older") {
        setResult(results, w.index, id, "stale_update")
        continue
      }
      if (f === "equal") {
        const commit = EMPTY_COMMIT()
        commit.offers.push(touch(offer, w.obs.v))
        const awaiting =
          pendingAlert &&
          costPayload(pendingAsValid(pendingAlert.pending!)) === w.payload
        const same = offerPayload(offer) === w.payload
        items.push({
          commit,
          index: w.index,
          id,
          outcome: awaiting ? "pending_review" : "unchanged",
          code: awaiting
            ? "awaiting_review"
            : same
              ? undefined
              : "order_key_equal_conflict",
        })
        continue
      }
      items.push({
        index: w.index,
        id,
        ...decide(offer, w, pendingAlert, threshold, opts.run_id),
      })
    }

    // Complete price snapshot: linked offers that disappeared → cost_missing.
    const missing: OfferRow[] = []
    if (opts.complete_snapshot && supplier.capabilities.prices_full_snapshot) {
      const present = new Set(
        observations.map((o) =>
          typeof o?.external_variant_id === "string"
            ? o.external_variant_id
            : ""
        )
      )
      // Only offers whose cost evidence is older than the snapshot; a stale
      // snapshot flags nothing (AG8-20).
      const all = await deps.store.listOffers(supplierId)
      const flagged =
        absentOffers(
          mode,
          snapshotKey(
            mode,
            cands.map((c) => c.key),
            opts.feed_generated_at
          ),
          all,
          (o) => ({ sequence: o.cost_source_sequence, at: o.cost_order_at }),
          (o) =>
            !present.has(o.external_variant_id) &&
            o.cost_amount_minor !== null &&
            o.cost_status !== "missing"
        ) ?? []
      const open = flagged.length
        ? await deps.store.listOpenAlerts(flagged.map((o) => o.id))
        : []
      for (const o of flagged) {
        missing.push(o)
        const commit = EMPTY_COMMIT()
        commit.offers.push({
          id: o.id,
          cost_status: "missing",
          cost_run_id: opts.run_id,
        })
        if (
          !open.some((a) => a.offer_id === o.id && a.type === "cost_missing")
        ) {
          commit.alerts_create.push(
            flagAlert(o, "cost_missing", "absent_from_snapshot", opts.run_id)
          )
        }
        items.push({
          commit,
          index: null,
          id: o.external_variant_id,
          outcome: "applied",
          code: "cost_missing",
        })
      }
    }

    const failed = await commitIsolated(
      deps.store,
      items.map((i) => i.commit),
      deps.logger
    )
    items.forEach((item, i) => {
      const r: ApplyResult = failed.has(i)
        ? {
            external_variant_id: item.id,
            outcome: "failed",
            code: "offer_write_failed",
          }
        : item.code
          ? {
              external_variant_id: item.id,
              outcome: item.outcome,
              code: item.code,
            }
          : { external_variant_id: item.id, outcome: item.outcome }
      if (item.index === null) results.push(r)
      else results[item.index] = r
    })
    deps.logger?.info("supplier_cost_applied", {
      observations: observations.length,
      missing: missing.length,
      run: opts.run_id,
    })
    return results
  }

  async function markStale(supplierId: SupplierId, at: Date): Promise<number> {
    const supplier = await supplierOf(supplierId)
    const minutes =
      supplier.mapping.cost_max_age_minutes ?? DEFAULT_COST_MAX_AGE_MINUTES
    const before = new Date(at.getTime() - minutes * 60_000).toISOString()
    const stale = (
      await deps.store.listObservedBefore(supplierId, "cost", before)
    ).filter((o) => o.cost_status === "valid" && o.cost_observed_at !== null)
    const open = stale.length
      ? await deps.store.listOpenAlerts(stale.map((o) => o.id))
      : []
    const commits = stale.map((o) => {
      const c = EMPTY_COMMIT()
      c.offers.push({ id: o.id, cost_status: "stale" })
      if (!open.some((a) => a.offer_id === o.id && a.type === "cost_stale")) {
        c.alerts_create.push(flagAlert(o, "cost_stale", "cost_stale", null))
      }
      return c
    })
    const failed = await commitIsolated(deps.store, commits, deps.logger)
    return stale.length - failed.size
  }

  async function acknowledgeAlert(
    alertId: string,
    decision: AckDecision,
    actor: string
  ): Promise<AckResult> {
    if (decision !== "accept" && decision !== "reject") {
      throw new SyncError(
        "invalid_decision",
        "decision must be accept or reject"
      )
    }
    if (typeof actor !== "string" || !actor.trim() || actor.length > 200) {
      throw new SyncError("invalid_actor", "an actor id is required")
    }
    // The decision is written atomically: the store locks alert and offer
    // and refuses if the alert is no longer open or the cost changed since
    // it was read (security M3). On a cost change we read again and decide
    // again (a newer cost now supersedes the pending one).
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await decideAck(alertId, decision, actor)
      try {
        await deps.store.acknowledge(result.write)
        return result.result
      } catch (e) {
        if (e instanceof SyncError && e.code === "cost_changed") continue
        throw e
      }
    }
    throw new SyncError("cost_changed", "cost kept changing; try again")
  }

  async function decideAck(
    alertId: string,
    decision: AckDecision,
    actor: string
  ): Promise<{ write: AckWrite; result: AckResult }> {
    const alert = await deps.store.getAlert(alertId)
    if (!alert) throw new SyncError("alert_not_found", "price alert not found")
    if (alert.status !== "open")
      throw new SyncError("alert_not_open", "price alert already acknowledged")
    const ack = {
      id: alert.id,
      acknowledged_at: now().toISOString(),
      acknowledged_by: actor,
    }
    if (!alert.pending || decision === "reject") {
      const resolution = alert.pending ? "rejected" : "noted"
      return {
        write: { alert: { ...ack, resolution } },
        result: { alert_id: alert.id, resolution, applied: false },
      }
    }
    const supplier = await supplierOf(alert.supplier_id)
    const [offer] = await deps.store.listOffers(alert.supplier_id, [
      alert.external_variant_id,
    ])
    const p = alert.pending
    const pendingKey: OrderKey =
      p.source_sequence && supplier.mapping.ordering === "source_sequence"
        ? { kind: "sequence", sequence: p.source_sequence }
        : { kind: "time", at: p.order_at ?? p.observed_at }
    const f = offer
      ? freshness(supplier.mapping.ordering, pendingKey, {
          sequence: offer.cost_source_sequence,
          at: offer.cost_order_at,
        })
      : "older"
    if (!offer || f === "older") {
      // Newer supplier evidence arrived after the pending change: applying
      // the pending value now would roll the cost back.
      return {
        write: { alert: { ...ack, resolution: "superseded" } },
        result: {
          alert_id: alert.id,
          resolution: "superseded",
          applied: false,
        },
      }
    }
    return {
      write: {
        alert: { ...ack, resolution: "accepted" },
        offer: {
          expect: {
            cost_currency: offer.cost_currency,
            cost_amount_minor: offer.cost_amount_minor,
            cost_source_sequence: offer.cost_source_sequence,
            cost_order_at: offer.cost_order_at,
          },
          patch: {
            id: offer.id,
            cost_currency: p.currency,
            cost_amount_minor: p.amount_minor,
            cost_includes_vat: p.cost_includes_vat,
            previous_cost_currency: offer.cost_currency,
            previous_cost_amount_minor: offer.cost_amount_minor,
            rrp_currency: p.rrp_currency,
            rrp_amount_minor: p.rrp_amount_minor,
            cost_status: "valid",
            // An accepted cost is the new baseline for drift (AG8-22).
            cost_baseline_currency: p.currency,
            cost_baseline_amount_minor: p.amount_minor,
          },
        },
        history: {
          supplier_id: offer.supplier_id,
          offer_id: offer.id,
          external_variant_id: offer.external_variant_id,
          old_currency: offer.cost_currency,
          old_amount_minor: offer.cost_amount_minor,
          new_currency: p.currency,
          new_amount_minor: p.amount_minor,
          change_bp: bpOrNull(
            offer.cost_currency,
            offer.cost_amount_minor,
            p.currency,
            p.amount_minor
          ),
          cost_includes_vat: p.cost_includes_vat,
          source_updated_at: p.source_updated_at,
          source_sequence: p.source_sequence,
          run_id: p.run_id,
          reason: "accepted",
        },
      },
      result: { alert_id: alert.id, resolution: "accepted", applied: true },
    }
  }

  return { applyCosts, markStale, acknowledgeAlert }
}

// ------------------------------------------------------------- decisions

function costPayload(v: ValidCost): string {
  return payloadText({
    c: v.currency,
    a: v.amount_minor,
    vat: v.includes_vat,
    rrp: v.rrp,
  })
}

function offerPayload(o: OfferRow): string {
  return payloadText({
    c: o.cost_currency,
    a: o.cost_amount_minor,
    vat: o.cost_includes_vat,
    rrp:
      o.rrp_currency && o.rrp_amount_minor
        ? { currency: o.rrp_currency, amount_minor: o.rrp_amount_minor }
        : null,
  })
}

function pendingAsValid(p: PendingCost): ValidCost {
  return {
    currency: p.currency,
    amount_minor: p.amount_minor,
    includes_vat: p.cost_includes_vat,
    rrp:
      p.rrp_currency && p.rrp_amount_minor
        ? { currency: p.rrp_currency, amount_minor: p.rrp_amount_minor }
        : null,
    observed_at: p.observed_at,
    source_updated_at: p.source_updated_at,
  }
}

function bpOrNull(
  oc: string | null,
  oa: string | null,
  nc: string,
  na: string
): string | null {
  return oc === nc && oa ? changeBp(oa, na) : null
}

function orderFields(
  key: OrderKey,
  obs: CostObservation,
  v: ValidCost,
  run_id: string
) {
  const s = toStored(key)
  return {
    cost_source_sequence: obs.source_sequence ?? s.sequence,
    cost_order_at: s.at,
    cost_source_updated_at: v.source_updated_at,
    cost_run_id: run_id,
  }
}

function touch(offer: OfferRow, v: ValidCost) {
  const newer =
    !offer.cost_observed_at ||
    Date.parse(v.observed_at) > Date.parse(offer.cost_observed_at)
  return {
    id: offer.id,
    ...(offer.cost_amount_minor !== null
      ? { cost_status: "valid" as const }
      : {}),
    ...(newer ? { cost_observed_at: v.observed_at } : {}),
  }
}

function flagAlert(
  o: OfferRow,
  type: AlertType,
  code: string,
  run_id: string | null
): AlertInput {
  return {
    supplier_id: o.supplier_id,
    offer_id: o.id,
    external_variant_id: o.external_variant_id,
    variant_id: o.variant_id,
    type,
    old_currency: o.cost_currency,
    old_amount_minor: o.cost_amount_minor,
    new_currency: null,
    new_amount_minor: null,
    change_bp: null,
    pending: null,
    code,
    run_id,
  }
}

/** A newer valid observation against the current offer. Pure. */
export function decide(
  offer: OfferRow,
  w: Cand,
  pendingAlert: AlertRow | undefined,
  thresholdBp: bigint,
  run_id: string
): { commit: OfferCommit; outcome: ApplyResult["outcome"]; code?: string } {
  const { obs, v } = w.obs
  const commit = EMPTY_COMMIT()
  const order = orderFields(w.key, obs, v, run_id)
  const observed = touch(offer, v)
  const rrp = {
    rrp_currency: v.rrp?.currency ?? null,
    rrp_amount_minor: v.rrp?.amount_minor ?? null,
  }
  const supersede = () => {
    if (pendingAlert) {
      commit.alerts_update.push({
        id: pendingAlert.id,
        status: "acknowledged",
        resolution: "superseded",
        acknowledged_by: "system",
        acknowledged_at: v.observed_at,
      })
    }
  }

  // First cost for this offer: record it, no alert.
  if (offer.cost_amount_minor === null || offer.cost_currency === null) {
    commit.offers.push({
      ...observed,
      ...order,
      ...rrp,
      cost_currency: v.currency,
      cost_amount_minor: v.amount_minor,
      cost_includes_vat: v.includes_vat,
      cost_status: "valid",
      cost_baseline_currency: v.currency,
      cost_baseline_amount_minor: v.amount_minor,
    })
    commit.history.push(history(offer, v, obs, null, run_id))
    supersede()
    return { commit, outcome: "applied", code: "first_cost" }
  }

  let suspicious: { type: AlertType; code: string; bp: string | null } | null =
    null
  let bp: string | null = null
  if (v.currency !== offer.cost_currency) {
    suspicious = {
      type: "currency_changed",
      code: "currency_changed",
      bp: null,
    }
  } else if (v.includes_vat !== offer.cost_includes_vat) {
    suspicious = {
      type: "cost_change_over_threshold",
      code: "vat_basis_changed",
      bp: changeBp(offer.cost_amount_minor, v.amount_minor),
    }
  } else if (v.amount_minor !== offer.cost_amount_minor) {
    bp = changeBp(offer.cost_amount_minor, v.amount_minor)
    if (absBig(bp) > thresholdBp) {
      suspicious = {
        type: "cost_change_over_threshold",
        code: "over_threshold",
        bp,
      }
    } else {
      // Cumulative drift (AG8-22): small steps under the threshold must not
      // add up unnoticed. Compare with the baseline, the first or last
      // operator-accepted cost.
      const base =
        offer.cost_baseline_amount_minor &&
        offer.cost_baseline_currency === v.currency
          ? offer.cost_baseline_amount_minor
          : offer.cost_amount_minor
      const drift = changeBp(base, v.amount_minor)
      if (absBig(drift) > thresholdBp) {
        suspicious = {
          type: "cost_change_over_threshold",
          code: "cumulative_drift",
          bp: drift,
        }
      }
    }
  }

  if (suspicious) {
    // Keep the current cost; the change waits for an operator. The ordering
    // fields advance so a re-sent observation is a no-op, not a new alert.
    commit.offers.push({ ...observed, ...order, cost_status: "valid" })
    const pending: PendingCost = {
      currency: v.currency,
      amount_minor: v.amount_minor,
      cost_includes_vat: v.includes_vat,
      rrp_currency: rrp.rrp_currency,
      rrp_amount_minor: rrp.rrp_amount_minor,
      source_updated_at: v.source_updated_at,
      source_sequence: order.cost_source_sequence,
      order_at: order.cost_order_at,
      observed_at: v.observed_at,
      run_id,
    }
    const fields = {
      type: suspicious.type,
      old_currency: offer.cost_currency,
      old_amount_minor: offer.cost_amount_minor,
      new_currency: v.currency,
      new_amount_minor: v.amount_minor,
      change_bp: suspicious.bp,
      pending,
      code: suspicious.code,
      run_id,
    }
    if (pendingAlert)
      commit.alerts_update.push({ id: pendingAlert.id, ...fields })
    else
      commit.alerts_create.push({
        supplier_id: offer.supplier_id,
        offer_id: offer.id,
        external_variant_id: offer.external_variant_id,
        variant_id: offer.variant_id,
        ...fields,
      })
    return { commit, outcome: "pending_review", code: suspicious.code }
  }

  supersede()
  if (bp === null) {
    // Same cost (newer evidence): refresh, RRP is information only.
    commit.offers.push({ ...observed, ...order, ...rrp, cost_status: "valid" })
    return { commit, outcome: "unchanged" }
  }
  commit.offers.push({
    ...observed,
    ...order,
    ...rrp,
    cost_amount_minor: v.amount_minor,
    previous_cost_amount_minor: offer.cost_amount_minor,
    previous_cost_currency: offer.cost_currency,
    cost_status: "valid",
  })
  commit.history.push(history(offer, v, obs, bp, run_id))
  commit.alerts_create.push({
    supplier_id: offer.supplier_id,
    offer_id: offer.id,
    external_variant_id: offer.external_variant_id,
    variant_id: offer.variant_id,
    type: BigInt(bp) > 0n ? "cost_increase" : "cost_decrease",
    old_currency: offer.cost_currency,
    old_amount_minor: offer.cost_amount_minor,
    new_currency: v.currency,
    new_amount_minor: v.amount_minor,
    change_bp: bp,
    pending: null,
    code: null,
    run_id,
  })
  return { commit, outcome: "applied" }
}

function history(
  offer: OfferRow,
  v: ValidCost,
  obs: CostObservation,
  bp: string | null,
  run_id: string
) {
  return {
    supplier_id: offer.supplier_id,
    offer_id: offer.id,
    external_variant_id: offer.external_variant_id,
    old_currency: offer.cost_currency,
    old_amount_minor: offer.cost_amount_minor,
    new_currency: v.currency,
    new_amount_minor: v.amount_minor,
    change_bp: bp,
    cost_includes_vat: v.includes_vat,
    source_updated_at: v.source_updated_at,
    source_sequence: obs.source_sequence ?? null,
    run_id,
    reason: "run" as const,
  }
}
