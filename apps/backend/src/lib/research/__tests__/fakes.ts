import type { RawLink, RawQuality } from "../inputs"
import type {
  AssumptionRow,
  CandidateFacts,
  CandidateRow,
  LifecyclePort,
  MatchRow,
  MatchStatus,
  ReportRowStored,
  ResearchSource,
  ResearchStore,
  ScoreRow,
} from "../ports"
import { RECENT } from "./fixtures"

/** In-memory stand-ins for the research ports (unit tests only). */

let seq = 0
const nextId = (p: string) => `${p}_${String(++seq).padStart(6, "0")}`

export class FakeStore implements ResearchStore {
  candidates: CandidateRow[] = []
  scores: ScoreRow[] = []
  assumptions: AssumptionRow[] = []
  reports: ReportRowStored[] = []
  clock = 0
  async listCandidates(
    f: { ids?: string[]; link_ids?: string[]; status?: string[] },
    page: { skip: number; take: number }
  ) {
    return this.candidates
      .filter(
        (c) =>
          (!f.ids || f.ids.includes(c.id)) &&
          (!f.link_ids || f.link_ids.includes(c.link_id)) &&
          (!f.status || f.status.includes(c.status))
      )
      .sort(
        (a, b) =>
          a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
      )
      .slice(page.skip, page.skip + page.take)
      .map((c) => ({ ...c }))
  }
  async createCandidate(row: Omit<CandidateRow, "id" | "created_at">) {
    if (this.candidates.some((c) => c.link_id === row.link_id)) {
      throw Object.assign(
        new Error("duplicate key value violates unique constraint"),
        { code: "23505" }
      )
    }
    const c = {
      ...row,
      id: nextId("rcand"),
      created_at: new Date(
        Date.UTC(2026, 11, 1, 0, 0, this.clock++)
      ).toISOString(),
    }
    this.candidates.push(c)
    return { ...c }
  }
  async deleteCandidate(id: string) {
    this.candidates = this.candidates.filter((c) => c.id !== id)
  }
  async updateCandidate(id: string, patch: Partial<CandidateRow>) {
    Object.assign(
      this.candidates.find((c) => c.id === id)!,
      patch
    )
  }
  async addScore(row: Omit<ScoreRow, "id">) {
    const s = { ...row, id: nextId("rscore") }
    this.scores.push(s)
    return s
  }
  async latestScores(ids: string[]) {
    const m = new Map<string, ScoreRow>()
    for (const s of this.scores)
      if (ids.includes(s.candidate_id)) m.set(s.candidate_id, s)
    return m
  }
  async listScores(id: string, take: number) {
    return this.scores
      .filter((s) => s.candidate_id === id)
      .reverse()
      .slice(0, take)
  }
  async addAssumption(row: Omit<AssumptionRow, "id">) {
    const a = { ...row, id: nextId("rassum") }
    this.assumptions.push(a)
    return a
  }
  async listAssumptions(ids: string[]) {
    return this.assumptions.filter((a) => ids.includes(a.candidate_id))
  }
  async createReport(row: Omit<ReportRowStored, "id">) {
    const r = { ...row, id: nextId("rrep") }
    this.reports.push(r)
    return r
  }
  async getReport(id: string) {
    return this.reports.find((r) => r.id === id) ?? null
  }
  async listReports(page: { skip: number; take: number }) {
    return [...this.reports].reverse().slice(page.skip, page.skip + page.take)
  }
  /** Active run locks by key (expiry as epoch ms). */
  locks = new Map<string, { token: string; expires: number }>()
  async acquireRunLock(key: string, ttlMs: number) {
    const cur = this.locks.get(key)
    if (cur && cur.expires > Date.now()) return null
    const token = nextId("rlock")
    this.locks.set(key, { token, expires: Date.now() + ttlMs })
    return token
  }
  async releaseRunLock(token: string) {
    for (const [k, v] of this.locks) if (v.token === token) this.locks.delete(k)
  }
}

/** Gate rules of section 5.1: `from` must be current; forward moves are +1 only. */
export class FakeLifecycle implements LifecyclePort {
  state = new Map<string, number>()
  events: {
    link_id: string
    from: number | null
    to: number
    evidence_ref: string
    rule_version: string
    actor: unknown
  }[] = []
  fail: Error | null = null
  async currentState(linkId: string) {
    return this.state.get(linkId) ?? null
  }
  async recordTransition(i: Parameters<LifecyclePort["recordTransition"]>[0]) {
    if (this.fail) throw this.fail
    const cur = this.state.get(i.link_id) ?? null
    if (
      cur !== i.from ||
      (i.to > (i.from ?? 0) && i.to !== (i.from ?? 0) + 1)
    ) {
      throw Object.assign(new Error("gate"), {
        name: "LifecycleError",
        code: "gate_not_met",
        status: 409,
      })
    }
    this.state.set(i.link_id, i.to)
    this.events.push(i)
    return i
  }
}

export function link(n: number, over: Partial<RawLink> = {}): RawLink {
  return {
    id: `splink_${n}`,
    supplier_id: "acme",
    product_id: `prod_${n}`,
    content_hash: `h${n}`,
    last_result: "applied",
    quarantine: null,
    last_run_id: "ssrun_1",
    variants: [{ external_variant_id: `V${n}`, variant_id: `variant_${n}` }],
    ...over,
  }
}

export const quality = (n: number, score: number | null = 80): RawQuality => ({
  id: `pqs_${n}`,
  score,
  rules_version: "q1.2026-11-27",
  components: [
    { rule: "identifiers", weight: 12, result: "pass" },
    { rule: "supplier_reliability", weight: 8, result: "fail" },
  ],
  computed_at: RECENT,
})

export class FakeSource implements ResearchSource {
  links: RawLink[] = []
  quality = new Map<string, RawQuality>()
  matchRows: MatchRow[] = []
  facts = new Map<string, Partial<CandidateFacts>>()
  async listLinksWithProduct(page: { skip: number; take: number }) {
    return this.links
      .filter((l) => l.product_id)
      .slice(page.skip, page.skip + page.take)
  }
  async qualityRows(ids: string[]) {
    return new Map([...this.quality].filter(([k]) => ids.includes(k)))
  }
  /** Adds a match between `splink_<a>` and `splink_<b>`. */
  match(a: number, b: number, status: MatchStatus = "proposed") {
    this.matchRows.push({
      link_a_id: `splink_${a}`,
      link_b_id: `splink_${b}`,
      status,
    })
  }
  async matches(ids: string[]) {
    return this.matchRows.filter(
      (m) => ids.includes(m.link_a_id) || ids.includes(m.link_b_id)
    )
  }
  async loadFacts(cs: CandidateRow[]) {
    const out = new Map<string, CandidateFacts>()
    for (const c of cs) {
      const l = this.links.find((x) => x.id === c.link_id)
      if (!l) continue
      const n = Number(l.id.split("_")[1])
      out.set(c.id, {
        link: l,
        quality: this.quality.get(l.id) ?? null,
        supplier: { status: "active", mapping: {} },
        runs: [{ id: `ssrun_${n}`, status: "succeeded", finished_at: RECENT }],
        offers: [
          {
            external_variant_id: `V${n}`,
            variant_id: `variant_${n}`,
            stock_state: "in_stock",
            stock_observed_at: RECENT,
            stock_stale: false,
            cost_currency: "EUR",
            cost_amount_minor: "500",
            cost_includes_vat: true,
            cost_status: "valid",
            cost_observed_at: RECENT,
          },
        ],
        cost_history_rows: 1,
        cost_history_latest: { id: `scost_${n}`, at: RECENT },
        open_cost_alerts: 0,
        open_cost_alert_refs: [],
        prices: [
          { variant_id: `variant_${n}`, currency_code: "eur", amount: 10 },
        ],
        price_includes_vat: true,
        ...this.facts.get(l.id),
      })
    }
    return out
  }
}
