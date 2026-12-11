import type { ComponentId } from "./rules"

/**
 * Research data types (product-lifecycle.md sections 3 and 5.2). Amounts are
 * integer minor units as decimal strings, never floats.
 */

export type EvidenceClass =
  | "verified"
  | "supplier_reported"
  | "estimated"
  | "assumed"
  | "unknown"
  | "ai_suggested"

export type Confidence = "high" | "medium" | "low"

export type StockState =
  | "in_stock"
  | "out_of_stock"
  | "backordered"
  | "preorder"
  | "discontinued"
  | "unknown"

export type Money = { currency: string; amount_minor: string }

/**
 * One stored row a `verified` value was computed from (product-lifecycle.md
 * section 3: verified values carry a source reference and timestamp).
 */
export type SourceRef = {
  /** Medusa entity, e.g. `supplier_sync_run`. */
  table: string
  id: string
  /** ISO time of the row's fact (finished_at, created_at); null if unknown. */
  at: string | null
}

/** One scored component: a known integer 0..10000, or `unknown` with a reason. */
export type Component = {
  id: ComponentId
  weight: number
  value: number | null
  evidence: EvidenceClass
  reason: string
  /** For `estimated` values. */
  formula_id?: string
  /** Where the value came from (row id, rules version, timestamp). */
  source_ref?: string
  /** Every stored row a `verified` value was computed from. */
  sources?: SourceRef[]
  /** Operator assumptions used (evidence `assumed`). */
  assumption_ids?: string[]
}

/** An input the score could not use, with the weight it would carry. */
export type MissingInput = {
  input:
    ComponentId | "demand" | "competition" | "conversion" | "safety_legal_ip"
  weight: number
  reason: string
}

export type DisqualifierCode =
  | "quarantined"
  | "canonical_validation_failed"
  | "quality_below_threshold"
  | "supplier_paused"
  | "supplier_disabled"
  | "supplier_runs_failing"
  | "no_cost"
  | "non_eur_cost"
  | "duplicate_of_better_candidate"

export type Disqualifier = { code: DisqualifierCode; detail: string }

/** Stored quality component (supplier-pipeline.md section 12). */
export type QualityComponentRow = {
  rule: string
  weight: number
  result: "pass" | "partial" | "fail" | "no_data"
}

export type FinishedRunStatus = "succeeded" | "partial" | "failed"

export type OfferInput = {
  external_variant_id: string
  variant_id: string | null
  stock_state: StockState | null
  stock_observed_at: string | null
  stock_stale: boolean | null
  cost: Money | null
  cost_includes_vat: boolean | null
  cost_status: "valid" | "invalid" | "missing" | "stale" | null
  cost_observed_at: string | null
}

/** Operator-entered assumption (evidence class `assumed`). */
export type AssumptionInput = {
  id: string
  key: AssumptionKey
  value: string
  entered_by: string
  entered_at: string
}

/** Inputs an operator may assume (only where the platform has no value). */
export const ASSUMPTION_KEYS = [
  "selling_price_eur_minor",
  "selling_price_vat_basis",
  "cost_vat_basis",
] as const
export type AssumptionKey = (typeof ASSUMPTION_KEYS)[number]

/**
 * Everything the research-v1 scorer reads for one candidate: PROMPT-004 rows
 * and Medusa facts, already loaded (see inputs.ts), plus assumptions.
 */
export type ResearchInputs = {
  candidate_id: string
  link_id: string
  supplier_id: string
  product_id: string
  /** ISO time the inputs were read (freshness is measured against it). */
  now: string
  link: {
    content_hash: string | null
    last_result: string | null
    quarantine: string[] | null
  }
  /** null: no stored quality score row. */
  quality: {
    id: string | null
    score: number | null
    rules_version: string
    components: QualityComponentRow[] | null
    computed_at: string
  } | null
  supplier: {
    status: string
    /** Finished, non-cancelled runs, newest first (at most the window). */
    runs: FinishedRunStatus[]
    /** The same runs as `runs`, in the same order, as source references. */
    run_refs: SourceRef[]
    stock_max_age_minutes: number
    cost_max_age_minutes: number
  }
  offers: OfferInput[]
  cost_history_rows: number
  /** Newest `supplier_cost_history` row of the candidate's offers. */
  cost_history_latest: SourceRef | null
  open_cost_alerts: number
  /** The open `supplier_price_alert` rows counted in `open_cost_alerts`. */
  open_cost_alert_refs: SourceRef[]
  /** Medusa selling prices without rules, per Medusa variant. */
  prices: { variant_id: string; currency: string; amount_minor: string }[]
  /** Medusa price preference of EUR: true gross, false net, null unknown. */
  price_includes_vat: boolean | null
  assumptions: AssumptionInput[]
  /** Set when the candidate is a duplicate of another candidate. */
  duplicate: {
    of_candidate_id: string
    /** Latest non-disqualified total of that candidate, null if none. */
    of_total: number | null
  } | null
}

export type ScoreOutcome = "scored" | "disqualified" | "blocked"

export type ScoreResult = {
  outcome: ScoreOutcome
  scoring_version: string
  /** null only when `blocked`. */
  total: number | null
  confidence: Confidence | null
  missing_weight: number
  components: Component[]
  missing: MissingInput[]
  disqualifiers: Disqualifier[]
  reasons: string[]
  /** Values that move a scored candidate back to state 3 when they change (section 2). */
  fingerprint: string
}
