import type { OfferInput, ResearchInputs } from "../types"

/** Synthetic research inputs (no real supplier or customer data). */
export const NOW = "2026-12-01T12:00:00.000Z"
export const RECENT = "2026-12-01T11:00:00.000Z"
export const OLD = "2026-10-01T00:00:00.000Z"

const QUALITY_COMPONENTS = [
  { rule: "identifiers", weight: 12, result: "pass" },
  { rule: "variants", weight: 10, result: "pass" },
  { rule: "cost", weight: 12, result: "pass" },
  { rule: "currency", weight: 6, result: "pass" },
  { rule: "stock", weight: 12, result: "pass" },
  { rule: "images", weight: 8, result: "pass" },
  { rule: "description", weight: 10, result: "partial" },
  { rule: "attributes", weight: 8, result: "pass" },
  { rule: "content_de", weight: 8, result: "pass" },
  { rule: "content_nl", weight: 6, result: "fail" },
  { rule: "supplier_reliability", weight: 8, result: "fail" },
] as const

export function offer(over: Partial<OfferInput> = {}): OfferInput {
  return {
    external_variant_id: "V1",
    variant_id: "variant_1",
    stock_state: "in_stock",
    stock_observed_at: RECENT,
    stock_stale: false,
    cost: { currency: "EUR", amount_minor: "600" },
    cost_includes_vat: true,
    cost_status: "valid",
    cost_observed_at: RECENT,
    ...over,
  }
}

/** A healthy candidate: every weighted component known, no disqualifier. */
export function inputs(over: Partial<ResearchInputs> = {}): ResearchInputs {
  return {
    candidate_id: "rcand_1",
    link_id: "splink_1",
    supplier_id: "acme",
    product_id: "prod_1",
    now: NOW,
    link: { content_hash: "h1", last_result: "applied", quarantine: null },
    quality: {
      id: "pqs_1",
      score: 80,
      rules_version: "q1.2026-11-27",
      components: QUALITY_COMPONENTS.map((c) => ({ ...c })),
      computed_at: RECENT,
    },
    supplier: {
      status: "active",
      runs: ["succeeded", "succeeded", "partial", "failed"],
      run_refs: ["ssrun_4", "ssrun_3", "ssrun_2", "ssrun_1"].map((id) => ({
        table: "supplier_sync_run",
        id,
        at: RECENT,
      })),
      stock_max_age_minutes: 1440,
      cost_max_age_minutes: 10080,
    },
    offers: [offer()],
    cost_history_rows: 2,
    cost_history_latest: {
      table: "supplier_cost_history",
      id: "scost_2",
      at: RECENT,
    },
    open_cost_alerts: 0,
    open_cost_alert_refs: [],
    prices: [
      { variant_id: "variant_1", currency: "EUR", amount_minor: "1000" },
    ],
    price_includes_vat: true,
    assumptions: [],
    duplicate: null,
    ...over,
  }
}
