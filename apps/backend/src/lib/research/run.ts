import { buildInputs } from "./inputs"
import {
  STATE_CANDIDATE,
  STATE_EVALUATED,
  STATE_NORMALISED,
  type CandidateRow,
  type LifecycleActor,
  type MatchStatus,
  type ResearchDeps,
  type ScoreRow,
} from "./ports"
import { buildReport, type ReportBody, type ReportScore } from "./report"
import { scoreCandidate } from "./score"
import {
  ASSUMPTION_KEYS,
  type AssumptionKey,
  type ResearchInputs,
} from "./types"

/**
 * Research service (product-lifecycle.md section 5.2): candidate generation,
 * scoring and reports. Lifecycle transitions 2 → 3, 3 → 4 and 4 → 3 go only
 * through the lifecycle port. Nothing here publishes, prices, orders or
 * approves anything.
 */

export class ResearchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = "ResearchError"
  }
}

/** A run lock older than this counts as left behind by a dead process (RS-L5). */
export const RUN_LOCK_TTL_MS = 30 * 60 * 1000
const RUN_LOCK_KEY = "research_run:store"

/**
 * Runs `fn` while holding the store's research run lock. A second generate or
 * score run started meanwhile fails up front with 409 `run_in_progress`
 * (RS-L5) instead of racing the first.
 */
async function withRunLock<T>(
  deps: ResearchDeps,
  fn: () => Promise<T>
): Promise<T> {
  const token = await deps.store.acquireRunLock(RUN_LOCK_KEY, RUN_LOCK_TTL_MS)
  if (!token) {
    throw new ResearchError(
      "run_in_progress",
      "another research run is in progress",
      409
    )
  }
  try {
    return await fn()
  } finally {
    // A failed release must not mask the run's own error. The lock then
    // expires on its own after RUN_LOCK_TTL_MS.
    try {
      await deps.store.releaseRunLock(token)
    } catch (e) {
      console.error(
        JSON.stringify({
          level: "error",
          message: "research run lock release failed",
          error: e instanceof Error ? e.name : "unknown",
        })
      )
    }
  }
}

/** JSON with sorted keys, so jsonb round trips compare equal. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : x
  )
}

const actorFields = (a: LifecycleActor) => ({
  actor_type: a.actor_type,
  actor_id: a.actor_id,
})

const PAGE = 200
export const MAX_IDS = 500

async function allCandidates(
  deps: ResearchDeps,
  filter: Parameters<ResearchDeps["store"]["listCandidates"]>[0]
): Promise<CandidateRow[]> {
  const out: CandidateRow[] = []
  for (let skip = 0; ; skip += PAGE) {
    const page = await deps.store.listCandidates(filter, { skip, take: PAGE })
    out.push(...page)
    if (page.length < PAGE) return out
  }
}

const older = (a: CandidateRow, b: CandidateRow) =>
  a.created_at < b.created_at || (a.created_at === b.created_at && a.id < b.id)

export type GenerateResult = {
  created: string[]
  /** Existing candidates whose 2 → 3 transition was missing and is now recorded. */
  repaired: string[]
  skipped: Record<string, number>
  duplicates_marked: { candidate_id: string; duplicate_of: string }[]
  /** Candidates whose match no longer holds; score them again to rank them. */
  duplicates_cleared: string[]
}

/**
 * Every link in state 2 with a Medusa product and a stored quality score and
 * no candidate yet becomes a candidate (2 → 3). Idempotent: a second run
 * creates nothing. Match candidates mark the newer candidate `duplicate_of`
 * the older one, and a mark is cleared when its match is gone; nothing is
 * merged.
 */
export function generateCandidates(
  deps: ResearchDeps,
  actor: LifecycleActor
): Promise<GenerateResult> {
  return withRunLock(deps, () => generateCandidatesLocked(deps, actor))
}

async function generateCandidatesLocked(
  deps: ResearchDeps,
  actor: LifecycleActor
): Promise<GenerateResult> {
  const result: GenerateResult = {
    created: [],
    repaired: [],
    skipped: {},
    duplicates_marked: [],
    duplicates_cleared: [],
  }
  const skip = (reason: string) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1
  }
  for (let offset = 0; ; offset += PAGE) {
    const links = await deps.source.listLinksWithProduct({
      skip: offset,
      take: PAGE,
    })
    if (!links.length) break
    const ids = links.map((l) => l.id)
    const [existing, quality] = await Promise.all([
      deps.store.listCandidates(
        { link_ids: ids },
        { skip: 0, take: ids.length }
      ),
      deps.source.qualityRows(ids),
    ])
    const byLink = new Map(existing.map((c) => [c.link_id, c]))
    for (const link of links) {
      const state = await deps.lifecycle.currentState(link.id)
      const have = byLink.get(link.id)
      if (have) {
        // Repair: a candidate whose transition was not recorded (crash between writes).
        if (state === STATE_NORMALISED && have.status !== "archived") {
          await transition(
            deps,
            have,
            STATE_NORMALISED,
            STATE_CANDIDATE,
            have.id,
            actor
          )
          result.repaired.push(have.id)
        } else {
          skip("candidate_exists")
        }
        continue
      }
      if (!link.product_id) {
        skip("no_product")
        continue
      }
      const q = quality.get(link.id)
      if (!q || q.score === null || q.score === undefined) {
        skip("quality_not_scored")
        continue
      }
      if (state !== STATE_NORMALISED) {
        skip(`lifecycle_state_${state ?? "none"}`)
        continue
      }
      let created: CandidateRow
      try {
        created = await deps.store.createCandidate({
          link_id: link.id,
          product_id: link.product_id,
          supplier_id: link.supplier_id,
          status: "candidate",
          duplicate_of: null,
          created_from_run_id: link.last_run_id ?? null,
          ...actorFields(actor),
        })
      } catch (e) {
        // A concurrent generation created it first (unique link_id).
        if (isDuplicate(e)) {
          skip("candidate_exists")
          continue
        }
        throw e
      }
      try {
        await transition(
          deps,
          created,
          STATE_NORMALISED,
          STATE_CANDIDATE,
          created.id,
          actor
        )
      } catch (e) {
        // No candidate without its lifecycle event: undo our own new row.
        await deps.store.deleteCandidate(created.id)
        if (codeOf(e) === "gate_not_met") {
          skip("lifecycle_gate_not_met")
          continue
        }
        throw e
      }
      result.created.push(created.id)
    }
    if (links.length < PAGE) break
  }
  const duplicates = await syncDuplicates(deps, actor)
  result.duplicates_marked = duplicates.marked
  result.duplicates_cleared = duplicates.cleared
  return result
}

/**
 * Recomputes every duplicate mark from the current matches. Candidates
 * connected by a match form a group; all but the oldest point at the oldest.
 * A mark whose match is gone (an operator decided `different` or `ignored`)
 * is cleared, so the candidate can be scored on its own again.
 *
 * An operator's `different` decision splits groups: two candidates decided
 * `different` never end up in the same group, even when a third candidate
 * matches both (finding F-1 of the PROMPT-005 report). Matches are joined one
 * at a time, confirmed ones first, then by the age of their candidates
 * (oldest first); a match that would join two `different` candidates is
 * skipped. If one pair of links has several matches, `different` wins over
 * `confirmed_same`, which wins over `proposed`.
 */
async function syncDuplicates(deps: ResearchDeps, actor: LifecycleActor) {
  const marked: GenerateResult["duplicates_marked"] = []
  const cleared: string[] = []
  const open = (await allCandidates(deps, {}))
    .filter((c) => c.status !== "archived")
    .sort((a, b) => (older(a, b) ? -1 : 1))
  // Candidates by age: index 0 is the oldest.
  const indexOf = new Map(open.map((c, i) => [c.link_id, i]))
  const RANK: Record<MatchStatus, number> = {
    proposed: 0,
    confirmed_same: 1,
    different: 2,
  }
  // One status per pair of candidates, whichever side it was read from.
  const pairs = new Map<string, { a: number; b: number; status: MatchStatus }>()
  for (let i = 0; i < open.length; i += PAGE) {
    const batch = open.slice(i, i + PAGE).map((c) => c.link_id)
    for (const m of await deps.source.matches(batch)) {
      const x = indexOf.get(m.link_a_id)
      const y = indexOf.get(m.link_b_id)
      if (x === undefined || y === undefined || x === y) continue
      const [a, b] = x < y ? [x, y] : [y, x]
      const key = `${a}:${b}`
      const known = pairs.get(key)
      if (!known || RANK[m.status] > RANK[known.status]) {
        pairs.set(key, { a, b, status: m.status })
      }
    }
  }
  const apart = new Map<number, number[]>()
  const same: { a: number; b: number; status: MatchStatus }[] = []
  for (const p of pairs.values()) {
    if (p.status === "different") {
      apart.set(p.a, [...(apart.get(p.a) ?? []), p.b])
      apart.set(p.b, [...(apart.get(p.b) ?? []), p.a])
    } else same.push(p)
  }
  same.sort((p, q) => RANK[q.status] - RANK[p.status] || p.a - q.a || p.b - q.b)
  // Each group is keyed by its oldest member.
  const groupOf = open.map((_, i) => i)
  const members = new Map(open.map((_, i) => [i, [i]]))
  for (const { a, b } of same) {
    const ga = groupOf[a]
    const gb = groupOf[b]
    if (ga === gb) continue
    const split = members
      .get(ga)!
      .some((x) => (apart.get(x) ?? []).some((y) => groupOf[y] === gb))
    if (split) continue
    const [root, other] = ga < gb ? [ga, gb] : [gb, ga]
    for (const x of members.get(other)!) groupOf[x] = root
    members.get(root)!.push(...members.get(other)!)
    members.delete(other)
  }
  for (const [i, c] of open.entries()) {
    const next = groupOf[i] === i ? null : open[groupOf[i]].id
    if (next === c.duplicate_of) continue
    await deps.store.updateCandidate(c.id, {
      duplicate_of: next,
      ...actorFields(actor),
    })
    if (next) marked.push({ candidate_id: c.id, duplicate_of: next })
    else cleared.push(c.id)
  }
  return { marked, cleared }
}

function codeOf(e: unknown): string | null {
  const c = (e as { code?: unknown })?.code
  return typeof c === "string" ? c : null
}

function isDuplicate(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? "")
  const code = codeOf(e)
  return (
    code === "23505" ||
    (e as { type?: string })?.type === "duplicate_error" ||
    /already exists|duplicate key|unique/i.test(msg)
  )
}

async function transition(
  deps: ResearchDeps,
  c: CandidateRow,
  from: number,
  to: number,
  evidence: string,
  actor: LifecycleActor
) {
  await deps.lifecycle.recordTransition({
    link_id: c.link_id,
    product_id: c.product_id,
    from,
    to,
    actor,
    evidence_ref: evidence,
    rule_version: deps.rules.version,
  })
}

export type ScoreSummary = {
  scored: {
    candidate_id: string
    score_id: string
    total: number
    confidence: string
    /** True when nothing changed since the latest score, so no row was stored (RS-L4). */
    unchanged?: boolean
  }[]
  disqualified: {
    candidate_id: string
    score_id: string
    codes: string[]
    unchanged?: boolean
  }[]
  blocked: { candidate_id: string; reason: string }[]
  transitions: { candidate_id: string; from: number; to: number }[]
}

/**
 * Scores candidates (all non-archived, or the given IDs). Writes a new
 * append-only score row per scored or disqualified candidate. Moves 3 → 4
 * when there is no disqualifier, 4 → 3 when a candidate becomes
 * disqualified or a section 2 trigger value changed (then 3 → 4 again when
 * the new score has no disqualifier). Blocked results store nothing.
 */
export async function scoreCandidates(
  deps: ResearchDeps,
  opts: { candidate_ids?: string[]; actor: LifecycleActor }
): Promise<ScoreSummary> {
  // Validate before taking the lock, so a bad request never blocks a run.
  if (opts.candidate_ids && opts.candidate_ids.length > MAX_IDS) {
    throw new ResearchError(
      "invalid_request",
      `at most ${MAX_IDS} candidate_ids`,
      400
    )
  }
  return withRunLock(deps, () => scoreCandidatesLocked(deps, opts))
}

async function scoreCandidatesLocked(
  deps: ResearchDeps,
  opts: { candidate_ids?: string[]; actor: LifecycleActor }
): Promise<ScoreSummary> {
  if (opts.candidate_ids && opts.candidate_ids.length > MAX_IDS) {
    throw new ResearchError(
      "invalid_request",
      `at most ${MAX_IDS} candidate_ids`,
      400
    )
  }
  const list = opts.candidate_ids
    ? await allCandidates(deps, { ids: opts.candidate_ids })
    : await allCandidates(deps, {
        status: ["candidate", "evaluated", "disqualified"],
      })
  if (opts.candidate_ids) {
    const found = new Set(list.map((c) => c.id))
    const missing = opts.candidate_ids.find((id) => !found.has(id))
    if (missing)
      throw new ResearchError("not_found", "candidate not found", 404)
  }
  const active = list.filter((c) => c.status !== "archived")
  // Group roots first so a duplicate compares against this run's root score.
  active.sort(
    (a, b) =>
      Number(!!a.duplicate_of) - Number(!!b.duplicate_of) ||
      a.id.localeCompare(b.id)
  )

  const summary: ScoreSummary = {
    scored: [],
    disqualified: [],
    blocked: [],
    transitions: [],
  }
  const runTotals = new Map<string, number | null>()
  for (let i = 0; i < active.length; i += PAGE) {
    const batch = active.slice(i, i + PAGE)
    const ids = batch.map((c) => c.id)
    const peerIds = batch
      .map((c) => c.duplicate_of)
      .filter((x): x is string => !!x && !runTotals.has(x))
    const [facts, assumptions, previous, peers] = await Promise.all([
      deps.source.loadFacts(batch, deps.rules),
      deps.store.listAssumptions(ids),
      deps.store.latestScores(ids),
      peerIds.length
        ? deps.store.latestScores(peerIds)
        : Promise.resolve(new Map<string, ScoreRow>()),
    ])
    for (const c of batch) {
      const f = facts.get(c.id)
      if (!f) {
        summary.blocked.push({ candidate_id: c.id, reason: "link_not_found" })
        continue
      }
      let duplicate: ResearchInputs["duplicate"] = null
      if (c.duplicate_of) {
        const peer = peers.get(c.duplicate_of)
        const ofTotal = runTotals.has(c.duplicate_of)
          ? runTotals.get(c.duplicate_of)!
          : peer && !(peer.disqualifiers as unknown[]).length
            ? peer.total
            : null
        duplicate = { of_candidate_id: c.duplicate_of, of_total: ofTotal }
      }
      const inputs = buildInputs(
        {
          candidate: c,
          ...f,
          assumptions: assumptions.filter((a) => a.candidate_id === c.id),
          duplicate,
          now: deps.now(),
        },
        deps.rules
      )
      const result = scoreCandidate(inputs, deps.rules)
      if (result.outcome === "blocked") {
        summary.blocked.push({
          candidate_id: c.id,
          reason: "quality_not_scored",
        })
        runTotals.set(c.id, null)
        continue
      }
      const prev = previous.get(c.id)
      // RS-L4: an identical result adds no row; the latest score stays current.
      const unchanged =
        !!prev &&
        prev.scoring_version === result.scoring_version &&
        canonical({
          fp: (prev.inputs as { fingerprint?: string })?.fingerprint,
          total: prev.total,
          confidence: prev.confidence,
          components: prev.components,
          missing: prev.missing,
          disqualifiers: prev.disqualifiers,
          reasons: prev.reasons,
        }) ===
          canonical({
            fp: result.fingerprint,
            total: result.total,
            confidence: result.confidence,
            components: result.components,
            missing: result.missing,
            disqualifiers: result.disqualifiers,
            reasons: result.reasons,
          })
      const row = unchanged
        ? prev!
        : await deps.store.addScore({
            candidate_id: c.id,
            scoring_version: result.scoring_version,
            inputs: { ...inputs, fingerprint: result.fingerprint } as Record<
              string,
              unknown
            >,
            weights: { ...deps.rules.weights },
            components: result.components,
            total: result.total!,
            confidence: result.confidence!,
            missing: result.missing,
            disqualifiers: result.disqualifiers,
            reasons: result.reasons,
            computed_at: deps.now().toISOString(),
            ...actorFields(opts.actor),
          })
      const state = await deps.lifecycle.currentState(c.link_id)
      const moves: [number, number][] = []
      const changed =
        !prev ||
        (prev.inputs as { fingerprint?: string })?.fingerprint !==
          result.fingerprint
      if (result.outcome === "scored") {
        runTotals.set(c.id, result.total)
        if (state === STATE_CANDIDATE) moves.push([3, 4])
        else if (state === STATE_EVALUATED && changed)
          moves.push([4, 3], [3, 4])
        summary.scored.push({
          candidate_id: c.id,
          score_id: row.id,
          total: result.total!,
          confidence: result.confidence!,
          ...(unchanged ? { unchanged: true } : {}),
        })
      } else {
        runTotals.set(c.id, null)
        if (state === STATE_EVALUATED) moves.push([4, 3])
        summary.disqualified.push({
          candidate_id: c.id,
          score_id: row.id,
          codes: result.disqualifiers.map((d) => d.code),
          ...(unchanged ? { unchanged: true } : {}),
        })
      }
      for (const [from, to] of moves) {
        await transition(deps, c, from, to, row.id, opts.actor)
        summary.transitions.push({ candidate_id: c.id, from, to })
      }
      const status = result.outcome === "scored" ? "evaluated" : "disqualified"
      if (c.status !== status)
        await deps.store.updateCandidate(c.id, {
          status,
          ...actorFields(opts.actor),
        })
    }
  }
  return summary
}

const toReportScore = (s: ScoreRow): ReportScore => ({
  id: s.id,
  candidate_id: s.candidate_id,
  scoring_version: s.scoring_version,
  total: s.total,
  confidence: s.confidence,
  components: s.components as ReportScore["components"],
  missing: s.missing as ReportScore["missing"],
  disqualifiers: s.disqualifiers as ReportScore["disqualifiers"],
  computed_at: s.computed_at,
})

/** Builds and stores a report over the latest scores (all non-archived candidates, or the given IDs). */
export async function createReport(
  deps: ResearchDeps,
  opts: { candidate_ids?: string[]; actor?: LifecycleActor } = {}
) {
  if (opts.candidate_ids && opts.candidate_ids.length > MAX_IDS) {
    throw new ResearchError(
      "invalid_request",
      `at most ${MAX_IDS} candidate_ids`,
      400
    )
  }
  const list = opts.candidate_ids
    ? await allCandidates(deps, { ids: opts.candidate_ids })
    : await allCandidates(deps, {
        status: ["candidate", "evaluated", "disqualified"],
      })
  if (opts.candidate_ids && list.length !== new Set(opts.candidate_ids).size) {
    throw new ResearchError("not_found", "candidate not found", 404)
  }
  const latest = new Map<string, ReportScore>()
  for (let i = 0; i < list.length; i += PAGE) {
    const m = await deps.store.latestScores(
      list.slice(i, i + PAGE).map((c) => c.id)
    )
    for (const [k, v] of m) latest.set(k, toReportScore(v))
  }
  const body: ReportBody = buildReport({
    candidates: list,
    latest,
    now: deps.now(),
  })
  return deps.store.createReport({
    scoring_version: body.scoring_versions.join(",") || deps.rules.version,
    generated_at: body.generated_at,
    candidate_ids: list.map((c) => c.id).sort(),
    body_json: body as unknown as Record<string, unknown>,
    ...(opts.actor ? actorFields(opts.actor) : {}),
  })
}

const MAX_MINOR = 10n ** 12n

/** Validates an operator assumption value; returns its unit. */
export function assumptionUnit(key: AssumptionKey, value: string): string {
  if (key === "selling_price_eur_minor") {
    if (
      !/^[0-9]{1,13}$/.test(value) ||
      BigInt(value) <= 0n ||
      BigInt(value) > MAX_MINOR
    ) {
      throw new ResearchError(
        "invalid_request",
        "value: a positive integer amount in euro cents",
        400
      )
    }
    return "EUR_minor"
  }
  if (value !== "net" && value !== "gross") {
    throw new ResearchError("invalid_request", 'value: "net" or "gross"', 400)
  }
  return "vat_basis"
}

/**
 * Records an operator assumption (evidence class `assumed`). It only fills
 * an input the platform does not know; it never overrides stored data.
 */
export async function addAssumption(
  deps: ResearchDeps,
  candidateId: string,
  input: { key: string; value: string; note?: string | null },
  enteredBy: string
) {
  if (!(ASSUMPTION_KEYS as readonly string[]).includes(input.key)) {
    throw new ResearchError(
      "invalid_request",
      "key: unknown assumption key",
      400
    )
  }
  const unit = assumptionUnit(input.key as AssumptionKey, input.value)
  const [c] = await deps.store.listCandidates(
    { ids: [candidateId] },
    { skip: 0, take: 1 }
  )
  if (!c) throw new ResearchError("not_found", "candidate not found", 404)
  return deps.store.addAssumption({
    candidate_id: c.id,
    key: input.key,
    value: input.value,
    unit,
    entered_by: enteredBy,
    entered_at: deps.now().toISOString(),
    note: input.note ?? null,
  })
}
