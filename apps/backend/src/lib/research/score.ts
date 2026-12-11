import { createHash } from "node:crypto"
import {
  BP,
  COMPONENT_IDS,
  RESEARCH_V1,
  type ComponentId,
  type ResearchRules,
} from "./rules"
import type {
  AssumptionInput,
  AssumptionKey,
  Component,
  Confidence,
  Disqualifier,
  MissingInput,
  OfferInput,
  ResearchInputs,
  ScoreResult,
  SourceRef,
} from "./types"

/**
 * research-v1 scoring (product-lifecycle.md section 5.2). A pure function of
 * stored inputs and a versioned rule set: no I/O, no clock, no AI, no
 * market data. Unknown components carry weight 0 and their weight is listed
 * as missing (never redistributed). All arithmetic is integer.
 */

export const MARGIN_FORMULA_ID = "margin-v1"
/** Supplier quality rule that duplicates supplier reliability (not counted twice). */
const QUALITY_RELIABILITY_RULE = "supplier_reliability"
const CANONICAL_FAILED = new Set(["blocked", "failed", "quarantined"])
/** Inputs without an approved source in v1 (always missing). */
const NO_SOURCE = ["demand", "competition", "conversion"] as const
export const SAFETY_NOT_CHECKED = "safety/legal/IP: not checked"

type Known = Omit<Component, "id" | "weight">

const unknown = (reason: string): Known => ({
  value: null,
  evidence: "unknown",
  reason,
})

const clampBp = (n: number) => Math.min(BP, Math.max(0, Math.trunc(n)))

const fresh = (at: string | null, maxMinutes: number, now: number) => {
  if (!at) return false
  const t = Date.parse(at)
  return Number.isFinite(t) && t <= now && now - t <= maxMinutes * 60000
}

const INT = /^-?[0-9]{1,18}$/

function assumption(
  list: AssumptionInput[],
  key: AssumptionKey
): AssumptionInput | undefined {
  // Latest entry wins (operators correct an assumption by adding a new one).
  return [...list]
    .filter((a) => a.key === key)
    .sort((a, b) => (a.entered_at < b.entered_at ? 1 : -1))[0]
}

/** Data quality: stored score × 100 recomputed without supplier reliability. */
function dataQuality(i: ResearchInputs): Known {
  const q = i.quality!
  const rows = q.components
  if (!Array.isArray(rows)) return unknown("quality_components_unreadable")
  let weight = 0
  let earned2 = 0
  for (const r of rows) {
    if (!r || typeof r.weight !== "number" || !Number.isInteger(r.weight)) {
      return unknown("quality_components_unreadable")
    }
    if (r.rule === QUALITY_RELIABILITY_RULE || r.result === "no_data") continue
    weight += r.weight
    earned2 +=
      r.weight * (r.result === "pass" ? 2 : r.result === "partial" ? 1 : 0)
  }
  if (weight <= 0) return unknown("no_quality_rule_with_data")
  // round(earned / weight × 10000) with integers only
  const value = clampBp(Math.floor((earned2 * BP + weight) / (2 * weight)))
  return {
    value,
    evidence: "verified",
    reason: `quality ${q.rules_version} without supplier_reliability`,
    source_ref: `${q.id ?? "quality"}@${q.computed_at}`,
  }
}

/**
 * Source reference of a `verified` value: the first (newest) contributing
 * row as `table:id@time`, plus every contributing row in `sources`.
 */
function withSources(sources: SourceRef[]) {
  const known = sources.filter((r) => r.id)
  if (!known.length) return {}
  const head = known[0]
  return {
    source_ref: `${head.table}:${head.id}@${head.at ?? "unknown"}`,
    sources: known.map((r) => ({ ...r })),
  }
}

function supplierReliability(i: ResearchInputs, rules: ResearchRules): Known {
  const runs = i.supplier.runs.slice(0, rules.reliability_window_runs)
  if (!runs.length) return unknown("no_finished_runs")
  const s = runs.filter((r) => r === "succeeded").length
  const p = runs.filter((r) => r === "partial").length
  const value = clampBp(
    Math.floor(((2 * s + p) * BP + runs.length) / (2 * runs.length))
  )
  const sources = i.supplier.run_refs.slice(0, runs.length)
  return {
    value,
    evidence: "verified",
    reason: `${s} succeeded, ${p} partial, ${runs.length - s - p} failed of last ${runs.length} finished runs`,
    ...withSources(sources),
  }
}

function stockAvailability(
  i: ResearchInputs,
  rules: ResearchRules,
  now: number
): Known {
  if (!i.offers.length) return unknown("no_stock_observed")
  const values: number[] = []
  for (const o of i.offers) {
    const st = o.stock_state
    if (!st || st === "unknown" || o.stock_stale) continue
    if (!fresh(o.stock_observed_at, i.supplier.stock_max_age_minutes, now))
      continue
    values.push(rules.stock_values[st])
  }
  if (!values.length) return unknown("stock_unknown_or_stale")
  // The product is as available as its best variant.
  return {
    value: Math.max(...values),
    evidence: "supplier_reported",
    reason: `best of ${values.length} variants with fresh stock`,
  }
}

function costStability(i: ResearchInputs, rules: ResearchRules): Known {
  if (i.cost_history_rows <= 0) return unknown("no_cost_history")
  const value = clampBp(
    BP - rules.cost_alert_penalty * Math.max(0, i.open_cost_alerts)
  )
  const sources = [
    ...(i.cost_history_latest ? [i.cost_history_latest] : []),
    ...i.open_cost_alert_refs,
  ]
  return {
    value,
    evidence: "verified",
    reason: `${i.open_cost_alerts} open cost alerts over ${i.cost_history_rows} cost history rows`,
    ...withSources(sources),
  }
}

type Basis = "net" | "gross" | null
const basisOf = (b: boolean | null | undefined): Basis =>
  b === true ? "gross" : b === false ? "net" : null
const basisValue = (a?: AssumptionInput): Basis =>
  a && (a.value === "net" || a.value === "gross") ? a.value : null

/**
 * Gross margin, formula margin-v1: (price − cost) / price, only when the
 * operator-set EUR price and a fresh EUR supplier cost are on the same known
 * VAT basis. No VAT rate is ever applied to convert one into the other.
 */
function grossMargin(i: ResearchInputs, now: number): Known {
  const used = new Set<string>()
  const priceAssumed = assumption(i.assumptions, "selling_price_eur_minor")
  const priceBasisAssumed = assumption(i.assumptions, "selling_price_vat_basis")
  const costBasisAssumed = assumption(i.assumptions, "cost_vat_basis")

  let priceBasis = basisOf(i.price_includes_vat)
  if (!priceBasis && basisValue(priceBasisAssumed)) {
    priceBasis = basisValue(priceBasisAssumed)
    used.add(priceBasisAssumed!.id)
  }

  let sawPrice = false
  let sawCost = false
  let sawMismatch = false
  const margins: number[] = []
  for (const o of i.offers) {
    const costOk =
      !!o.cost &&
      o.cost.currency === "EUR" &&
      o.cost_status === "valid" &&
      INT.test(o.cost.amount_minor) &&
      BigInt(o.cost.amount_minor) >= 0n &&
      fresh(o.cost_observed_at, i.supplier.cost_max_age_minutes, now)
    if (!costOk) continue
    sawCost = true

    const marks: string[] = []
    let price: bigint | null = null
    const p = o.variant_id
      ? i.prices.find(
          (x) =>
            x.variant_id === o.variant_id &&
            x.currency === "EUR" &&
            INT.test(x.amount_minor)
        )
      : undefined
    if (p) price = BigInt(p.amount_minor)
    else if (priceAssumed && INT.test(priceAssumed.value)) {
      price = BigInt(priceAssumed.value)
      marks.push(priceAssumed.id)
    }
    if (price === null || price <= 0n) continue
    sawPrice = true

    let costBasis = basisOf(o.cost_includes_vat)
    if (!costBasis && basisValue(costBasisAssumed)) {
      costBasis = basisValue(costBasisAssumed)
      marks.push(costBasisAssumed!.id)
    }
    if (!priceBasis || !costBasis || priceBasis !== costBasis) {
      sawMismatch = true
      continue
    }
    const cost = BigInt(o.cost!.amount_minor)
    const m = ((price - cost) * BigInt(BP)) / price
    margins.push(clampBp(Number(m < 0n ? 0n : m > BigInt(BP) ? BigInt(BP) : m)))
    for (const id of marks) used.add(id)
  }
  if (!margins.length) {
    if (!sawCost) return unknown("no_fresh_eur_cost")
    if (!sawPrice) return unknown("no_selling_price")
    if (sawMismatch) return unknown("vat_basis_mismatch")
    return unknown("no_selling_price")
  }
  // Conservative: the lowest variant margin.
  const assumed = [...used]
  return {
    value: Math.min(...margins),
    evidence: assumed.length ? "assumed" : "estimated",
    formula_id: MARGIN_FORMULA_ID,
    reason: `lowest of ${margins.length} variant margins, ${priceBasis} VAT basis`,
    ...(assumed.length ? { assumption_ids: assumed.sort() } : {}),
  }
}

function disqualifiers(
  i: ResearchInputs,
  rules: ResearchRules,
  total: number
): Disqualifier[] {
  const out: Disqualifier[] = []
  if (i.link.quarantine?.length) {
    out.push({
      code: "quarantined",
      detail: i.link.quarantine.slice(0, 5).join(","),
    })
  }
  if (i.link.last_result && CANONICAL_FAILED.has(i.link.last_result)) {
    out.push({
      code: "canonical_validation_failed",
      detail: i.link.last_result,
    })
  }
  const q = i.quality?.score
  if (typeof q === "number" && q < rules.disqualify.quality_below) {
    out.push({
      code: "quality_below_threshold",
      detail: `${q} < ${rules.disqualify.quality_below}`,
    })
  }
  if (i.supplier.status === "paused")
    out.push({ code: "supplier_paused", detail: "paused" })
  if (i.supplier.status === "disabled")
    out.push({ code: "supplier_disabled", detail: "disabled" })
  const n = rules.disqualify.failed_runs_in_a_row
  const lastN = i.supplier.runs.slice(0, n)
  if (lastN.length === n && lastN.every((r) => r === "failed")) {
    out.push({
      code: "supplier_runs_failing",
      detail: `last ${n} finished runs failed`,
    })
  }
  const costs = i.offers.filter((o) => o.cost && o.cost.amount_minor !== "")
  if (!costs.length) out.push({ code: "no_cost", detail: "no supplier cost" })
  const foreign = costs.find((o) => o.cost!.currency !== "EUR")
  if (foreign) {
    out.push({
      code: "non_eur_cost",
      detail: `${String(foreign.cost!.currency).slice(0, 3)} without an approved conversion source`,
    })
  }
  const d = i.duplicate
  // Strictly better peer, or an equal one with the lower candidate id: of an
  // equal pair exactly one survives, deterministically.
  if (
    d &&
    d.of_total !== null &&
    (d.of_total > total ||
      (d.of_total === total && d.of_candidate_id < i.candidate_id))
  ) {
    out.push({
      code: "duplicate_of_better_candidate",
      detail: `${d.of_candidate_id} scores ${d.of_total}`,
    })
  }
  return out
}

function confidenceFor(
  missingWeight: number,
  rules: ResearchRules,
  capMedium: boolean
): Confidence {
  const band: Confidence =
    missingWeight <= rules.confidence.high_max_missing
      ? "high"
      : missingWeight <= rules.confidence.medium_max_missing
        ? "medium"
        : "low"
  return capMedium && band === "high" ? "medium" : band
}

/** Values whose change moves a scored candidate back to state 3 (section 2). */
export function fingerprintOf(
  i: ResearchInputs,
  rules: ResearchRules,
  now: number
) {
  const sellable = i.offers.some(
    (o) =>
      o.stock_state === "in_stock" &&
      !o.stock_stale &&
      fresh(o.stock_observed_at, i.supplier.stock_max_age_minutes, now)
  )
  // Cost trigger (section 2): a change beyond the supplier's alert threshold
  // or a currency change. PROMPT-004 turns every such change (and cumulative
  // drift, and a VAT basis change) into a price alert and keeps the stored
  // cost until an operator accepts it, so the open alert set carries the
  // trigger: opening, accepting or rejecting an alert changes it. A cost
  // change within the threshold is applied without an alert and is not a
  // trigger. The currency is kept so a cost appearing or vanishing counts.
  const costs = i.offers
    .map(
      (o: OfferInput) => `${o.external_variant_id}=${o.cost?.currency ?? "-"}`
    )
    .sort()
  // A pending alert also lowers cost stability at unchanged cost.
  const alerts = [
    i.open_cost_alerts,
    i.open_cost_alert_refs.map((r) => r.id).sort(),
  ]
  const body = JSON.stringify([
    rules.version,
    i.link.content_hash,
    sellable,
    costs,
    alerts,
  ])
  return createHash("sha256").update(body).digest("hex")
}

export function scoreCandidate(
  inputs: ResearchInputs,
  rules: ResearchRules = RESEARCH_V1
): ScoreResult {
  const now = Date.parse(inputs.now)
  const fingerprint = fingerprintOf(inputs, rules, now)
  const always: MissingInput[] = [
    ...NO_SOURCE.map((input) => ({
      input,
      weight: 0,
      reason: "no_approved_source",
    })),
    { input: "safety_legal_ip" as const, weight: 0, reason: "not_checked" },
  ]

  // A null quality score never reaches scoring as a 0 (section 5.2).
  if (!inputs.quality || inputs.quality.score === null) {
    return {
      outcome: "blocked",
      scoring_version: rules.version,
      total: null,
      confidence: null,
      missing_weight: BP,
      components: [],
      missing: always,
      disqualifiers: [],
      reasons: ["blocked: quality_not_scored", SAFETY_NOT_CHECKED],
      fingerprint,
    }
  }

  const evals: Record<ComponentId, Known> = {
    data_quality: dataQuality(inputs),
    supplier_reliability: supplierReliability(inputs, rules),
    stock_availability: stockAvailability(inputs, rules, now),
    cost_stability: costStability(inputs, rules),
    gross_margin: grossMargin(inputs, now),
  }
  const components: Component[] = COMPONENT_IDS.map((id) => ({
    id,
    weight: rules.weights[id],
    ...evals[id],
  }))
  let weighted = 0
  let missingWeight = 0
  const missing: MissingInput[] = []
  for (const c of components) {
    if (c.value === null) {
      missingWeight += c.weight
      missing.push({ input: c.id, weight: c.weight, reason: c.reason })
    } else {
      weighted += c.value * c.weight
    }
  }
  const total = clampBp(Math.floor(weighted / BP))
  const anyAssumed = components.some((c) => c.evidence === "assumed")
  // Safety/legal/IP is never checked in v1, so confidence is at most medium.
  const confidence = confidenceFor(missingWeight, rules, true)
  const dq = disqualifiers(inputs, rules, total)
  const reasons = [
    ...components.map(
      (c) =>
        `${c.id}: ${c.value === null ? "unknown" : c.value} (${c.evidence}) ${c.reason}`
    ),
    `missing weight ${missingWeight} bp, not redistributed`,
    ...(anyAssumed
      ? ["operator assumptions used: confidence at most medium"]
      : []),
    SAFETY_NOT_CHECKED,
    ...dq.map((d) => `disqualified: ${d.code} (${d.detail})`),
  ]
  return {
    outcome: dq.length ? "disqualified" : "scored",
    scoring_version: rules.version,
    total,
    confidence,
    missing_weight: missingWeight,
    components,
    missing: [...missing, ...always],
    disqualifiers: dq,
    reasons,
    fingerprint,
  }
}
