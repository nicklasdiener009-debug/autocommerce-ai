import {
  DEFAULT_COST_MAX_AGE_S,
  alertDedupeKey,
  evaluateAlerts,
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

export function costMaxAgeS(
  env: Record<string, string | undefined> = process.env
): number {
  const v = Number(env.PRICING_COST_MAX_AGE_S)
  return Number.isSafeInteger(v) && v > 0 ? v : DEFAULT_COST_MAX_AGE_S
}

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
  for (const snap of await pricing.alertSnapshots(opts.store_id ?? null)) {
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
      const dedupe_key = alertDedupeKey(
        snap.store_id,
        snap.variant_id,
        snap.region_id,
        f.kind
      )
      const { alert, created } = await pricing.raiseAlert({
        store_id: snap.store_id,
        variant_id: snap.variant_id,
        region_id: snap.region_id,
        kind: f.kind,
        severity: f.severity,
        dedupe_key,
        details: { ...f.details, proposal_id: snap.proposal_id },
        seen_at: now,
      })
      if (created) out.raised++
      else out.refreshed++
      if (alert.exception_id) continue
      const exception_id = await openException(container, {
        kind: ALERT_EXCEPTION_KIND,
        severity: f.severity,
        store_id: snap.store_id,
        subject_type: "pricing_alert",
        subject_id: alert.id,
        dedupe_key,
        reason_code: f.kind,
        evidence: {
          variant_id: snap.variant_id,
          region_id: snap.region_id,
          ...f.details,
        },
        responsible_role: "pricing_admin",
        recommended_action:
          f.kind === "margin_below_minimum"
            ? "review the cost data and propose a compliant price"
            : "refresh the cost data or exchange rate, then re-check",
        retry_eligible: false,
        approval_required: false,
      })
      if (exception_id) {
        await pricing.linkAlertException(alert.id, exception_id)
        out.exceptions++
      }
    }
    out.resolved += await pricing.resolveAlerts(snap, kinds, now)
  }
  return out
}
