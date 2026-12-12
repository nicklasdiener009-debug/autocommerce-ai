import type {
  RawAssumption,
  RawLink,
  RawOffer,
  RawQuality,
  RawRef,
  RawRun,
  RawSupplier,
} from "./inputs"
import type { ResearchRules } from "./rules"

/**
 * What the research service needs, as ports (product-lifecycle.md section
 * 5.2). `ResearchStore` is the `product_research` module; `ResearchSource`
 * reads PROMPT-004 data and Medusa prices (read only); `LifecyclePort` is
 * the shared `lifecycle` module service (section 5.1, AG-005-01). Unit tests
 * use in-memory fakes; medusa.ts wires the real modules.
 */

export type CandidateStatus =
  "candidate" | "evaluated" | "disqualified" | "archived"

export type CandidateRow = {
  id: string
  link_id: string
  product_id: string
  supplier_id: string
  status: CandidateStatus
  duplicate_of: string | null
  created_from_run_id: string | null
  /** Who created or last changed the candidate (RS-L3). */
  actor_type?: string | null
  actor_id?: string | null
  created_at: string
}

export type ScoreRow = {
  id: string
  candidate_id: string
  scoring_version: string
  inputs: Record<string, unknown>
  weights: Record<string, number>
  components: unknown[]
  total: number
  confidence: "high" | "medium" | "low"
  missing: unknown[]
  disqualifiers: unknown[]
  reasons: string[]
  computed_at: string
  /** Who ran the scoring (RS-L3). */
  actor_type?: string | null
  actor_id?: string | null
}

export type AssumptionRow = RawAssumption & {
  candidate_id: string
  unit: string | null
  note: string | null
}

export type ReportRowStored = {
  id: string
  scoring_version: string
  generated_at: string
  candidate_ids: string[]
  body_json: Record<string, unknown>
  actor_type?: string | null
  actor_id?: string | null
}

export interface ResearchStore {
  listCandidates(
    filter: { ids?: string[]; link_ids?: string[]; status?: CandidateStatus[] },
    page: { skip: number; take: number }
  ): Promise<CandidateRow[]>
  /** Unique on link_id: a second create for a link throws. */
  createCandidate(
    row: Omit<CandidateRow, "id" | "created_at">
  ): Promise<CandidateRow>
  deleteCandidate(id: string): Promise<void>
  updateCandidate(
    id: string,
    patch: Partial<
      Pick<CandidateRow, "status" | "duplicate_of" | "actor_type" | "actor_id">
    >
  ): Promise<void>
  /** Append-only. */
  addScore(row: Omit<ScoreRow, "id">): Promise<ScoreRow>
  /** Latest score per candidate by computed_at. */
  latestScores(candidateIds: string[]): Promise<Map<string, ScoreRow>>
  listScores(candidateId: string, take: number): Promise<ScoreRow[]>
  addAssumption(row: Omit<AssumptionRow, "id">): Promise<AssumptionRow>
  listAssumptions(candidateIds: string[]): Promise<AssumptionRow[]>
  createReport(row: Omit<ReportRowStored, "id">): Promise<ReportRowStored>
  getReport(id: string): Promise<ReportRowStored | null>
  listReports(page: { skip: number; take: number }): Promise<ReportRowStored[]>
  /**
   * Takes the run lock for `key` (RS-L5). Returns a token, or null when
   * another unexpired run holds it. A lock past `ttlMs` counts as released.
   */
  acquireRunLock(key: string, ttlMs: number): Promise<string | null>
  releaseRunLock(token: string): Promise<void>
}

/** Stored PROMPT-004 facts and Medusa prices of one candidate. */
export type CandidateFacts = {
  link: RawLink
  quality: RawQuality | null
  supplier: RawSupplier
  runs: RawRun[]
  offers: RawOffer[]
  cost_history_rows: number
  cost_history_latest?: RawRef | null
  open_cost_alerts: number
  open_cost_alert_refs?: RawRef[]
  prices: { variant_id: string; currency_code: string; amount: unknown }[]
  price_includes_vat: boolean | null
}

export type MatchStatus = "proposed" | "confirmed_same" | "different"

export type MatchRow = {
  link_a_id: string
  link_b_id: string
  status: MatchStatus
}

export interface ResearchSource {
  /** Links that have a Medusa product, ordered by id. */
  listLinksWithProduct(page: { skip: number; take: number }): Promise<RawLink[]>
  qualityRows(linkIds: string[]): Promise<Map<string, RawQuality>>
  /**
   * Supplier matches touching these links: proposed or confirmed as the same
   * product, or decided `different` by an operator. `ignored` matches are
   * left out: they say nothing about whether two links are the same product.
   */
  matches(linkIds: string[]): Promise<MatchRow[]>
  /** Missing links (deleted) are absent from the map. */
  loadFacts(
    candidates: CandidateRow[],
    rules: ResearchRules
  ): Promise<Map<string, CandidateFacts>>
}

export type LifecycleState = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
export const STATE_NORMALISED = 2
export const STATE_CANDIDATE = 3
export const STATE_EVALUATED = 4

export type LifecycleActor = {
  actor_type: "system" | "admin" | "agent"
  actor_id: string
}

/** The part of the `lifecycle` module service research uses (section 5.1). */
export interface LifecyclePort {
  currentState(linkId: string): Promise<number | null>
  recordTransition(input: {
    link_id: string
    product_id?: string
    from: number | null
    to: number
    actor: LifecycleActor
    evidence_ref: string
    rule_version: string
  }): Promise<unknown>
}

export type ResearchDeps = {
  store: ResearchStore
  source: ResearchSource
  lifecycle: LifecyclePort
  rules: ResearchRules
  now(): Date
}
