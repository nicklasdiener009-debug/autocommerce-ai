import {
  ALERT_WINDOW_DAYS,
  STORE_LEVEL_VARIANT,
  alertDedupeKey,
  costMaxAgeS,
  evaluateAlerts,
  evaluateRefundRate,
  evaluateShippingChange,
  type AlertFinding,
  type AlertKind,
} from "../../modules/pricing/rules"
import {
  log,
  openException,
  pricingService,
  resolveStorePrices,
  type Resolver,
} from "./store-prices"

/**
 * Pricing alerts (brief AG-012-02 item 6, commerce-operations.md 7.3). For
 * every store price that has a proposal, checks the newest proposal's cost
 * data against the live store price: margin under the rule minimum, missing
 * or stale cost data, a stale exchange rate. Writes alerts and exceptions
 * only; never changes a price or a proposal.
 */
export type AlertRunResult = {
  checked: number
  skipped: number
  raised: number
  refreshed: number
  resolved: number
  exceptions: number
}

/**
 * Exception kind for pricing alerts. The frozen ExceptionKind list has no
 * pricing kind; `price_changed` (a live price needs attention) is used with
 * the alert kind as `reason_code` until the lead adds pricing kinds.
 */
export const ALERT_EXCEPTION_KIND = "price_changed" as const

export { costMaxAgeS }

export async function runPricingAlerts(
  container: Resolver,
  opts: { now?: Date; store_id?: string | null; cost_max_age_s?: number } = {}
): Promise<AlertRunResult> {
  const now = opts.now ?? new Date()
  const maxAge = opts.cost_max_age_s ?? costMaxAgeS()
  const pricing = pricingService(container)
  const prices = resolveStorePrices(container)
  const out: AlertRunResult = {
    checked: 0,
    skipped: 0,
    raised: 0,
    refreshed: 0,
    resolved: 0,
    exceptions: 0,
  }
  const snapshots = await pricing.alertSnapshots(opts.store_id ?? null)
  const snapshotKeys = new Set(snapshots.map((x) => keyOf(x)))
  for (const snap of snapshots) {
    let current: number | null
    try {
      current = await prices.read(
        snap.store_id,
        snap.variant_id,
        snap.region_id
      )
    } catch (e) {
      log(container, "alerts.read_failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
      out.skipped++
      continue
    }
    if (current === null) {
      out.skipped++
      continue
    }
    out.checked++
    const findings = evaluateAlerts({
      inputs: snap.inputs,
      cost_observed_at: snap.cost_observed_at,
      current_minor: current,
      now,
      cost_max_age_s: maxAge,
    })
    const kinds: AlertKind[] = []
    for (const f of findings) {
      kinds.push(f.kind)
      await raiseFinding(
        container,
        f,
        snap,
        { proposal_id: snap.proposal_id },
        now,
        out
      )
    }
    out.resolved += await pricing.resolveAlerts(snap, kinds, now)
  }
  await runStoreChecks(container, opts, snapshotKeys, now, out)
  return out
}

/** Page size of the open-alert read in runStoreChecks. */
const ALERT_PAGE = 500

type Key = { store_id: string; variant_id: string; region_id: string | null }
const keyOf = (k: Key) => `${k.store_id}|${k.variant_id}|${k.region_id ?? ""}`

/** Raises or refreshes one alert and opens its exception once. */
async function raiseFinding(
  container: Resolver,
  f: AlertFinding,
  key: Key,
  extra: Record<string, unknown>,
  now: Date,
  out: AlertRunResult
): Promise<void> {
  const pricing = pricingService(container)
  const dedupe_key = alertDedupeKey(
    key.store_id,
    key.variant_id,
    key.region_id,
    f.kind
  )
  const { alert, created } = await pricing.raiseAlert({
    store_id: key.store_id,
    variant_id: key.variant_id,
    region_id: key.region_id,
    kind: f.kind,
    severity: f.severity,
    dedupe_key,
    details: { ...f.details, ...extra },
    seen_at: now,
  })
  if (created) out.raised++
  else out.refreshed++
  if (alert.exception_id) return
  const exception_id = await openException(container, {
    kind: ALERT_EXCEPTION_KIND,
    severity: f.severity,
    store_id: key.store_id,
    subject_type: "pricing_alert",
    subject_id: alert.id,
    // the alert key joins its parts with "|", which ops_exception keys refuse
    dedupe_key: dedupe_key.replace(/\|/g, ":"),
    reason_code: f.kind,
    evidence: {
      variant_id: key.variant_id,
      region_id: key.region_id,
      ...f.details,
    },
    responsible_role: "pricing_admin",
    recommended_action: RECOMMENDED[f.kind],
    retry_eligible: false,
    approval_required: false,
  })
  if (exception_id) {
    await pricing.linkAlertException(alert.id, exception_id)
    out.exceptions++
  }
}

const RECOMMENDED: Record<AlertKind, string> = {
  margin_below_minimum: "review_cost_data_and_propose_compliant_price",
  cost_data_missing: "refresh_cost_data_or_exchange_rate_then_recheck",
  exchange_rate_stale: "refresh_cost_data_or_exchange_rate_then_recheck",
  refund_rate_high: "review_refund_causes_and_product_quality_no_auto_change",
  shipping_cost_changed: "review_supplier_shipping_cost_and_propose_price",
}

/**
 * FINAL-03. Per store (all, or `opts.store_id`):
 *  - a live store price whose variant has no usable proposal has no cost
 *    evidence, so missing cost = breach (lead DEC): `cost_data_missing`
 *    (reason `no_proposal`) holds the variant until a proposal with complete
 *    cost data exists; the alert resolves itself then, or when the price is
 *    gone. A price read failure skips the store and logs (never opens a hold
 *    from a failed read, never lifts one).
 *  - store-level refund-rate and shipping-cost alerts (no variant, hold
 *    nothing; they recommend an action only).
 */
async function runStoreChecks(
  container: Resolver,
  opts: { store_id?: string | null },
  snapshotKeys: Set<string>,
  now: Date,
  out: AlertRunResult
): Promise<void> {
  const pricing = pricingService(container)
  const prices = resolveStorePrices(container)
  let stores: Awaited<ReturnType<typeof prices.stores>>
  try {
    stores = opts.store_id
      ? [await prices.store(opts.store_id)]
      : await prices.stores()
  } catch (e) {
    log(container, "alerts.stores_failed", {
      code: (e as { code?: string })?.code ?? "unknown",
    })
    return
  }
  for (const store of stores) {
    try {
      const priced = await prices.listPriced(store.id)
      const live = new Set<string>()
      for (const p of priced) {
        const key: Key = {
          store_id: store.id,
          variant_id: p.variant_id,
          region_id: p.region_id,
        }
        live.add(keyOf(key))
        if (snapshotKeys.has(keyOf(key))) continue
        out.checked++
        await raiseFinding(
          container,
          {
            kind: "cost_data_missing",
            severity: "high",
            details: { reason: "no_proposal", label: "unknown" },
          },
          key,
          {},
          now,
          out
        )
      }
      // resolve no_proposal alerts whose price is gone (a variant with a
      // proposal is resolved by the proposal pass above)
      // Read every page first: resolving while paging would shift the
      // offsets of the open list and skip rows (IR-W2-273 L2).
      const open: Awaited<ReturnType<typeof pricing.listAlerts>> = []
      for (let offset = 0; ; offset += ALERT_PAGE) {
        const page = await pricing.listAlerts({
          store_id: store.id,
          status: "open",
          limit: ALERT_PAGE,
          offset,
        })
        open.push(...page)
        if (page.length < ALERT_PAGE) break
      }
      for (const a of open) {
        if (
          a.kind !== "cost_data_missing" ||
          (a.details as { reason?: string })?.reason !== "no_proposal"
        )
          continue
        const key: Key = {
          store_id: a.store_id,
          variant_id: a.variant_id,
          region_id: a.region_id,
        }
        if (live.has(keyOf(key)) || snapshotKeys.has(keyOf(key))) continue
        out.resolved += await pricing.resolveAlerts(key, [], now)
      }
    } catch (e) {
      log(container, "alerts.unproposed_failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    }
    await runStoreLevel(container, store, now, out)
  }
}

async function runStoreLevel(
  container: Resolver,
  store: { id: string; sales_channel_id?: string | null },
  now: Date,
  out: AlertRunResult
): Promise<void> {
  const pricing = pricingService(container)
  const key: Key = {
    store_id: store.id,
    variant_id: STORE_LEVEL_VARIANT,
    region_id: null,
  }
  try {
    const findings: AlertFinding[] = []
    if (store.sales_channel_id) {
      const since = new Date(now.getTime() - ALERT_WINDOW_DAYS * 86_400_000)
      const refund = evaluateRefundRate(
        await pricing.refundRateStats(store.id, store.sales_channel_id, since)
      )
      if (refund) findings.push(refund)
    }
    const ship = evaluateShippingChange(
      await pricing.shippingStats(store.id, now, ALERT_WINDOW_DAYS)
    )
    if (ship) findings.push(ship)
    for (const f of findings)
      await raiseFinding(container, f, key, {}, now, out)
    out.resolved += await pricing.resolveAlerts(
      key,
      findings.map((f) => f.kind),
      now
    )
  } catch (e) {
    // a failed read neither raises nor resolves anything
    log(container, "alerts.store_level_failed", {
      code: (e as { code?: string })?.code ?? "unknown",
    })
  }
}
