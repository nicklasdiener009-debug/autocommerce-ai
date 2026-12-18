import { RESEARCH_V1 } from "../rules"
import {
  MAX_IDS,
  ResearchError,
  addAssumption,
  createReport,
  generateCandidates,
  scoreCandidates,
} from "../run"
import type { ResearchDeps } from "../ports"
import { FakeLifecycle, FakeSource, FakeStore, link, quality } from "./fakes"
import { renderReportText } from "../report"
import { NOW, RECENT } from "./fixtures"

/** Candidate generation, scoring transitions, reports and assumptions (section 5.2). */

const ACTOR = { actor_type: "system" as const, actor_id: "test" }

function setup(n = 3) {
  const store = new FakeStore()
  const source = new FakeSource()
  const lifecycle = new FakeLifecycle()
  for (let i = 1; i <= n; i++) {
    source.links.push(link(i))
    source.quality.set(`splink_${i}`, quality(i))
    lifecycle.state.set(`splink_${i}`, 2)
  }
  const deps: ResearchDeps = {
    store,
    source,
    lifecycle,
    rules: RESEARCH_V1,
    now: () => new Date(NOW),
  }
  return { store, source, lifecycle, deps }
}

describe("candidate generation", () => {
  it("creates one candidate per eligible link (2 → 3) and is idempotent", async () => {
    const { deps, store, lifecycle, source } = setup(3)
    source.links.push(link(4, { product_id: null }))
    source.links.push(link(5))
    lifecycle.state.set("splink_5", 2) // no quality score
    source.links.push(link(6))
    source.quality.set("splink_6", quality(6, null)) // quality row, null score
    lifecycle.state.set("splink_6", 2)
    source.links.push(link(7))
    source.quality.set("splink_7", quality(7))
    lifecycle.state.set("splink_7", 1) // not normalised yet
    source.links.push(link(8))
    source.quality.set("splink_8", quality(8)) // no lifecycle events

    const first = await generateCandidates(deps, ACTOR)
    expect(first.created).toHaveLength(3)
    expect(first.skipped).toEqual({
      quality_not_scored: 2,
      lifecycle_state_1: 1,
      lifecycle_state_none: 1,
    })
    expect(
      store.candidates.map((c) => [c.link_id, c.status, c.product_id])
    ).toEqual([
      ["splink_1", "candidate", "prod_1"],
      ["splink_2", "candidate", "prod_2"],
      ["splink_3", "candidate", "prod_3"],
    ])
    expect(
      lifecycle.events.map((e) => [e.link_id, e.from, e.to, e.rule_version])
    ).toEqual([
      ["splink_1", 2, 3, "research-v1"],
      ["splink_2", 2, 3, "research-v1"],
      ["splink_3", 2, 3, "research-v1"],
    ])
    expect(lifecycle.events[0].evidence_ref).toBe(store.candidates[0].id)
    expect(store.candidates[0].created_from_run_id).toBe("ssrun_1")

    const second = await generateCandidates(deps, ACTOR)
    expect(second.created).toEqual([])
    expect(second.skipped.candidate_exists).toBe(3)
    expect(store.candidates).toHaveLength(3)
    expect(lifecycle.events).toHaveLength(3)
  })

  it("repairs a candidate whose 2 → 3 event is missing, without a second row", async () => {
    const { deps, store, lifecycle } = setup(1)
    await generateCandidates(deps, ACTOR)
    lifecycle.state.set("splink_1", 2) // as if the event write was lost
    const r = await generateCandidates(deps, ACTOR)
    expect(r.repaired).toEqual([store.candidates[0].id])
    expect(store.candidates).toHaveLength(1)
    expect(lifecycle.state.get("splink_1")).toBe(3)
  })

  it("removes its own new row when the lifecycle gate refuses", async () => {
    const { deps, store, lifecycle } = setup(1)
    lifecycle.fail = Object.assign(new Error("gate"), {
      code: "gate_not_met",
      status: 409,
    })
    const r = await generateCandidates(deps, ACTOR)
    expect(r.skipped).toEqual({ lifecycle_gate_not_met: 1 })
    expect(store.candidates).toEqual([])
    lifecycle.fail = new Error("db down")
    await expect(generateCandidates(deps, ACTOR)).rejects.toThrow("db down")
    expect(store.candidates).toEqual([])
  })

  it("skips a candidate a concurrent run created first", async () => {
    const { deps, store } = setup(1)
    const create = store.createCandidate.bind(store)
    store.createCandidate = async (row) => {
      await create(row)
      return create(row) // the second insert hits the unique link_id
    }
    const r = await generateCandidates(deps, ACTOR)
    expect(r.skipped).toEqual({ candidate_exists: 1 })
  })

  it("marks the newer candidate duplicate_of the older one; never merges", async () => {
    const { deps, store, source } = setup(4)
    source.match(1, 2)
    source.match(1, 3)
    source.match(3, 2, "confirmed_same")
    const r = await generateCandidates(deps, ACTOR)
    const [a, b, c, d] = store.candidates
    expect(r.duplicates_marked).toEqual([
      { candidate_id: b.id, duplicate_of: a.id },
      { candidate_id: c.id, duplicate_of: a.id },
    ])
    expect(store.candidates).toHaveLength(4)
    expect(a.duplicate_of).toBeNull()
    expect(d.duplicate_of).toBeNull()
    const again = await generateCandidates(deps, ACTOR)
    expect(again.duplicates_marked).toEqual([])
  })

  it("clears the mark when the match is gone, and the candidate ranks again", async () => {
    const { deps, store, source, lifecycle } = setup(2)
    source.match(1, 2)
    await generateCandidates(deps, ACTOR)
    const [a, b] = store.candidates
    const before = await scoreCandidates(deps, { actor: ACTOR })
    expect(before.disqualified.map((d) => d.candidate_id)).toEqual([b.id])

    source.matchRows[0].status = "different" // the operator decided
    const r = await generateCandidates(deps, ACTOR)
    expect(r.duplicates_marked).toEqual([])
    expect(r.duplicates_cleared).toEqual([b.id])
    expect(b.duplicate_of).toBeNull()
    const after = await scoreCandidates(deps, { actor: ACTOR })
    expect(after.disqualified).toEqual([])
    expect(after.scored.map((s) => s.candidate_id)).toEqual([a.id, b.id])
    expect(lifecycle.state.get("splink_2")).toBe(4)
    expect((await generateCandidates(deps, ACTOR)).duplicates_cleared).toEqual(
      []
    )
  })

  it("marks a whole chain of matches in one run", async () => {
    const { deps, store, source } = setup(3)
    source.match(1, 3)
    source.match(3, 2)
    await generateCandidates(deps, ACTOR)
    const root = store.candidates[0].id
    expect(store.candidates.map((c) => c.duplicate_of)).toEqual([
      null,
      root,
      root,
    ])
    const again = await generateCandidates(deps, ACTOR)
    expect(again.duplicates_marked).toEqual([])
    expect(again.duplicates_cleared).toEqual([])
  })

  describe("an operator's `different` decision splits a group (F-1)", () => {
    it("is not overridden by a third candidate that matches both", async () => {
      const { deps, store, source } = setup(3)
      source.match(1, 2, "different")
      source.match(1, 3)
      source.match(3, 2)
      await generateCandidates(deps, ACTOR)
      const [a, b, c] = store.candidates
      expect(b.duplicate_of).toBeNull()
      expect(c.duplicate_of).toBe(a.id)
      const again = await generateCandidates(deps, ACTOR)
      expect(again.duplicates_marked).toEqual([])
      expect(again.duplicates_cleared).toEqual([])
    })

    it("keeps the separated candidate out of disqualification even when it scores lower", async () => {
      const { deps, store, source, lifecycle } = setup(3)
      source.match(1, 3)
      source.match(3, 2)
      source.facts.set("splink_2", { open_cost_alerts: 1 })
      await generateCandidates(deps, ACTOR)
      const [a, b, c] = store.candidates
      expect(b.duplicate_of).toBe(a.id) // the transitive mark before the decision
      expect(
        (await scoreCandidates(deps, { actor: ACTOR })).disqualified.map(
          (d) => d.candidate_id
        )
      ).toContain(b.id)

      source.match(1, 2, "different")
      const r = await generateCandidates(deps, ACTOR)
      expect(r.duplicates_cleared).toEqual([b.id])
      expect(r.duplicates_marked).toEqual([])
      expect(c.duplicate_of).toBe(a.id)
      const after = await scoreCandidates(deps, {
        candidate_ids: [b.id],
        actor: ACTOR,
      })
      expect(after.disqualified).toEqual([])
      expect(after.scored.map((s) => s.candidate_id)).toEqual([b.id])
      expect(lifecycle.state.get("splink_2")).toBe(4)
    })

    it("joins confirmed matches before proposed ones", async () => {
      const { deps, store, source } = setup(3)
      source.match(1, 2, "different")
      source.match(1, 3) // proposed, but older
      source.match(2, 3, "confirmed_same")
      await generateCandidates(deps, ACTOR)
      const [a, b, c] = store.candidates
      expect(a.duplicate_of).toBeNull()
      expect(b.duplicate_of).toBeNull()
      expect(c.duplicate_of).toBe(b.id)
    })

    it("keeps candidates apart when the separating chain is long", async () => {
      const { deps, store, source } = setup(5)
      source.match(1, 5, "different")
      source.match(1, 2)
      source.match(2, 3)
      source.match(3, 4)
      source.match(4, 5)
      await generateCandidates(deps, ACTOR)
      const [a, , , , e] = store.candidates
      const ids = store.candidates.map((x) => x.duplicate_of)
      expect(ids.slice(1, 4)).toEqual([a.id, a.id, a.id])
      expect(e.duplicate_of).toBeNull()
    })

    it("lets `different` win when the same pair also has a same-product match", async () => {
      const { deps, store, source } = setup(2)
      source.match(1, 2, "confirmed_same")
      source.match(2, 1, "different")
      await generateCandidates(deps, ACTOR)
      expect(store.candidates.map((x) => x.duplicate_of)).toEqual([null, null])
    })

    it("counts a repeated match row once", async () => {
      const { deps, store, source } = setup(3)
      source.match(1, 3)
      source.match(1, 3)
      await generateCandidates(deps, ACTOR)
      const [a, b, c] = store.candidates
      expect(b.duplicate_of).toBeNull()
      expect(c.duplicate_of).toBe(a.id)
    })
  })
})

describe("scoring", () => {
  async function generated(n = 2) {
    const s = setup(n)
    await generateCandidates(s.deps, ACTOR)
    return s
  }

  it("moves scored candidates 3 → 4 with the score as evidence; re-scoring unchanged data moves nothing", async () => {
    const { deps, store, lifecycle } = await generated(2)
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.scored).toHaveLength(2)
    expect(r.transitions).toEqual([
      { candidate_id: store.candidates[0].id, from: 3, to: 4 },
      { candidate_id: store.candidates[1].id, from: 3, to: 4 },
    ])
    expect(lifecycle.events[lifecycle.events.length - 1].evidence_ref).toBe(
      r.scored[1].score_id
    )
    expect(store.candidates.every((c) => c.status === "evaluated")).toBe(true)
    const s = store.scores[0]
    expect(s.scoring_version).toBe("research-v1")
    expect(s.weights).toEqual(RESEARCH_V1.weights)
    expect(Number.isInteger(s.total)).toBe(true)
    expect((s.inputs as any).fingerprint).toMatch(/^[0-9a-f]{64}$/)

    const again = await scoreCandidates(deps, { actor: ACTOR })
    expect(again.transitions).toEqual([])
    // RS-L4: identical results add no score row.
    expect(again.scored.every((x) => x.unchanged)).toBe(true)
    expect(store.scores).toHaveLength(2)
  })

  it("a section 2 trigger change moves 4 → 3 → 4; a new disqualifier moves 4 → 3", async () => {
    const { deps, store, source, lifecycle } = await generated(2)
    await scoreCandidates(deps, { actor: ACTOR })
    source.links[0].content_hash = "changed"
    source.facts.set("splink_2", { supplier: { status: "paused" } })
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.transitions).toEqual([
      { candidate_id: store.candidates[0].id, from: 4, to: 3 },
      { candidate_id: store.candidates[0].id, from: 3, to: 4 },
      { candidate_id: store.candidates[1].id, from: 4, to: 3 },
    ])
    expect(r.disqualified).toEqual([
      {
        candidate_id: store.candidates[1].id,
        score_id: expect.any(String),
        codes: ["supplier_paused"],
      },
    ])
    expect(store.candidates[1].status).toBe("disqualified")
    expect(lifecycle.state.get("splink_2")).toBe(3)
  })

  it("a new pending cost alert at unchanged cost moves 4 → 3 → 4 on the new score; unchanged data then moves nothing", async () => {
    const { deps, store, source, lifecycle } = await generated(1)
    await scoreCandidates(deps, { actor: ACTOR })
    const first = store.scores[store.scores.length - 1]
    source.facts.set("splink_1", {
      open_cost_alerts: 1,
      open_cost_alert_refs: [{ id: "spalert_1", at: RECENT }],
    })
    const events = lifecycle.events.length
    const r = await scoreCandidates(deps, { actor: ACTOR })
    const id = store.candidates[0].id
    expect(r.transitions).toEqual([
      { candidate_id: id, from: 4, to: 3 },
      { candidate_id: id, from: 3, to: 4 },
    ])
    const newScore = r.scored[0].score_id
    expect(newScore).not.toBe(first.id)
    // The stored cost did not move; only the alert evidence did.
    const scored = store.scores.find((s) => s.id === newScore)!
    expect((scored.inputs as any).offers).toEqual((first.inputs as any).offers)
    expect(
      lifecycle.events.slice(events).map((e) => [e.from, e.to, e.evidence_ref])
    ).toEqual([
      [4, 3, newScore],
      [3, 4, newScore],
    ])
    const stability = (scored.components as any[]).find(
      (c) => c.id === "cost_stability"
    )
    expect(stability).toMatchObject({ value: 7500, evidence: "verified" })
    expect(stability.sources.map((x: any) => x.id)).toEqual([
      "scost_1",
      "spalert_1",
    ])

    const again = await scoreCandidates(deps, { actor: ACTOR })
    expect(again.transitions).toEqual([])
    expect(lifecycle.events).toHaveLength(events + 2)
    expect(lifecycle.state.get("splink_1")).toBe(4)
  })

  it("a disqualified candidate stays in state 3", async () => {
    const { deps, source, lifecycle } = setup(1)
    source.facts.set("splink_1", { offers: [] })
    await generateCandidates(deps, ACTOR)
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.disqualified[0].codes).toEqual(["no_cost"])
    expect(r.transitions).toEqual([])
    expect(lifecycle.state.get("splink_1")).toBe(3)
  })

  it("a null quality score found at scoring is blocked: no score row, no transition", async () => {
    const { deps, store, source } = await generated(1)
    source.quality.set("splink_1", quality(1, null))
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.blocked).toEqual([
      { candidate_id: store.candidates[0].id, reason: "quality_not_scored" },
    ])
    expect(store.scores).toEqual([])
    expect(store.candidates[0].status).toBe("candidate")
  })

  it("a candidate whose link vanished is blocked (link_not_found)", async () => {
    const { deps, source } = await generated(1)
    source.links = []
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.blocked[0].reason).toBe("link_not_found")
  })

  it("a duplicate scoring no better than its root is disqualified, the root is not", async () => {
    const { deps, store, source } = setup(2)
    source.match(2, 1)
    source.facts.set("splink_2", { open_cost_alerts: 1 })
    await generateCandidates(deps, ACTOR)
    const r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.scored.map((x) => x.candidate_id)).toEqual([
      store.candidates[0].id,
    ])
    expect(r.disqualified[0].codes).toEqual(["duplicate_of_better_candidate"])
    // Scoring only the duplicate compares against the root's stored score.
    const only = await scoreCandidates(deps, {
      candidate_ids: [store.candidates[1].id],
      actor: ACTOR,
    })
    expect(only.disqualified[0].codes).toEqual([
      "duplicate_of_better_candidate",
    ])
  })

  it("validates candidate_ids", async () => {
    const { deps } = await generated(1)
    await expect(
      scoreCandidates(deps, { candidate_ids: ["rcand_nope"], actor: ACTOR })
    ).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    })
    await expect(
      scoreCandidates(deps, {
        candidate_ids: Array(MAX_IDS + 1).fill("x"),
        actor: ACTOR,
      })
    ).rejects.toBeInstanceOf(ResearchError)
  })

  it("uses operator assumptions (evidence assumed)", async () => {
    const { deps, store, source } = await generated(1)
    source.facts.set("splink_1", { price_includes_vat: null })
    const c = store.candidates[0]
    let r = await scoreCandidates(deps, { actor: ACTOR })
    const margin = (i: number) =>
      (store.scores[i].components as any[]).find((x) => x.id === "gross_margin")
    expect(margin(0)).toMatchObject({
      value: null,
      reason: "vat_basis_mismatch",
    })
    const a = await addAssumption(
      deps,
      c.id,
      { key: "selling_price_vat_basis", value: "gross" },
      "user_1"
    )
    expect(a).toMatchObject({
      unit: "vat_basis",
      entered_by: "user_1",
      entered_at: NOW,
    })
    r = await scoreCandidates(deps, { actor: ACTOR })
    expect(r.scored).toHaveLength(1)
    expect(margin(1)).toMatchObject({
      value: 5000,
      evidence: "assumed",
      assumption_ids: [a.id],
    })
  })
})

describe("assumptions", () => {
  it.each([
    [{ key: "demand", value: "1" }, "invalid_request"],
    [{ key: "selling_price_eur_minor", value: "12.50" }, "invalid_request"],
    [{ key: "selling_price_eur_minor", value: "0" }, "invalid_request"],
    [
      { key: "selling_price_eur_minor", value: "10000000000001" },
      "invalid_request",
    ],
    [{ key: "cost_vat_basis", value: "maybe" }, "invalid_request"],
  ])("rejects %j", async (input, code) => {
    const { deps } = setup(0)
    await expect(
      addAssumption(deps, "rcand_x", input, "u")
    ).rejects.toMatchObject({ code, status: 400 })
  })
  it("404 for an unknown candidate; stores unit and note", async () => {
    const { deps, store } = setup(1)
    await expect(
      addAssumption(
        deps,
        "rcand_x",
        { key: "cost_vat_basis", value: "net" },
        "u"
      )
    ).rejects.toMatchObject({ code: "not_found", status: 404 })
    await generateCandidates(deps, ACTOR)
    const a = await addAssumption(
      deps,
      store.candidates[0].id,
      {
        key: "selling_price_eur_minor",
        value: "1999",
        note: "planned shelf price",
      },
      "u"
    )
    expect(a).toMatchObject({ unit: "EUR_minor", note: "planned shelf price" })
  })
})

describe("reports", () => {
  it("stores a ranked report over the latest scores", async () => {
    const { deps, store, source } = setup(3)
    source.facts.set("splink_2", { open_cost_alerts: 2 })
    source.facts.set("splink_3", { supplier: { status: "disabled" } })
    await generateCandidates(deps, ACTOR)
    await scoreCandidates(deps, {
      candidate_ids: [
        store.candidates[0].id,
        store.candidates[1].id,
        store.candidates[2].id,
      ],
      actor: ACTOR,
    })
    const r = await createReport(deps)
    const body = r.body_json as any
    expect(body.label).toBe("research score, not a demand forecast")
    expect(body.ranked.map((x: any) => x.candidate_id)).toEqual([
      store.candidates[0].id,
      store.candidates[1].id,
    ])
    expect(body.disqualified.map((x: any) => x.candidate_id)).toEqual([
      store.candidates[2].id,
    ])
    expect(r.candidate_ids).toHaveLength(3)
    // Verified components keep their source rows and timestamps in reports.
    const rel = body.ranked[0].components.find(
      (c: any) => c.id === "supplier_reliability"
    )
    expect(rel).toMatchObject({
      evidence: "verified",
      source_ref: `supplier_sync_run:ssrun_1@${RECENT}`,
      sources: [{ table: "supplier_sync_run", id: "ssrun_1", at: RECENT }],
    })
    const cost = body.ranked[0].components.find(
      (c: any) => c.id === "cost_stability"
    )
    expect(cost.source_ref).toBe(`supplier_cost_history:scost_1@${RECENT}`)
    expect(renderReportText(body)).toContain(
      `(source supplier_sync_run:ssrun_1@${RECENT})`
    )
    expect(r.scoring_version).toBe("research-v1")
    await expect(
      createReport(deps, { candidate_ids: ["rcand_nope"] })
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      createReport(deps, { candidate_ids: Array(MAX_IDS + 1).fill("x") })
    ).rejects.toMatchObject({
      status: 400,
    })
    const empty = await createReport({ ...deps, store: new FakeStore() })
    expect(empty.scoring_version).toBe("research-v1")
  })
})

describe("RS-L3 actor, RS-L4 unchanged scores, RS-L5 run lock", () => {
  const OTHER = { actor_type: "admin" as const, actor_id: "user_01ABC" }

  it("records the actor on candidates, score rows, candidate updates and reports", async () => {
    const { deps, store } = setup(2)
    await generateCandidates(deps, OTHER)
    expect(store.candidates.every((c) => c.actor_id === "user_01ABC")).toBe(
      true
    )
    await scoreCandidates(deps, { actor: ACTOR })
    expect(store.scores.every((s) => s.actor_id === "test")).toBe(true)
    expect(store.scores[0].actor_type).toBe("system")
    expect(store.candidates.every((c) => c.actor_id === "test")).toBe(true)
    const r = await createReport(deps, { actor: OTHER })
    expect(r.actor_id).toBe("user_01ABC")
    expect(r.actor_type).toBe("admin")
  })

  it("adds a score row only when the result changed", async () => {
    const { deps, store, source } = setup(2)
    await generateCandidates(deps, ACTOR)
    await scoreCandidates(deps, { actor: ACTOR })
    const again = await scoreCandidates(deps, { actor: OTHER })
    expect(store.scores).toHaveLength(2)
    expect(again.scored.map((s) => s.score_id).sort()).toEqual(
      store.scores.map((s) => s.id).sort()
    )
    source.facts.set("splink_2", { supplier: { status: "paused" } })
    const changed = await scoreCandidates(deps, { actor: OTHER })
    expect(store.scores).toHaveLength(3)
    expect(changed.disqualified[0].unchanged).toBeUndefined()
    expect(changed.scored[0].unchanged).toBe(true)
  })

  it("a concurrent run gets 409 run_in_progress and the lock is released after a run or a failure", async () => {
    const { deps, store } = setup(2)
    await generateCandidates(deps, ACTOR)
    const token = await store.acquireRunLock("research_run:store", 60_000)
    expect(token).toBeTruthy()
    for (const run of [
      () => scoreCandidates(deps, { actor: ACTOR }),
      () => generateCandidates(deps, ACTOR),
    ]) {
      await expect(run()).rejects.toMatchObject({
        code: "run_in_progress",
        status: 409,
      })
    }
    await store.releaseRunLock(token!)
    await expect(scoreCandidates(deps, { actor: ACTOR })).resolves.toBeTruthy()
    expect(store.locks.size).toBe(0)
    deps.source.listLinksWithProduct = async () => {
      throw new Error("boom")
    }
    await expect(generateCandidates(deps, ACTOR)).rejects.toThrow("boom")
    expect(store.locks.size).toBe(0)
  })

  it("a failed lock release neither masks the run's error nor fails a good run", async () => {
    const { deps, store } = setup(1)
    const spy = jest.spyOn(console, "error").mockImplementation(() => {})
    store.releaseRunLock = async () => {
      throw new Error("db down")
    }
    await expect(scoreCandidates(deps, { actor: ACTOR })).resolves.toBeTruthy()
    store.locks.clear()
    deps.source.listLinksWithProduct = async () => {
      throw new Error("boom")
    }
    await expect(generateCandidates(deps, ACTOR)).rejects.toThrow("boom")
    expect(spy).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })

  it("an invalid score request never takes the lock", async () => {
    const { deps, store } = setup(1)
    const token = await store.acquireRunLock("research_run:store", 60_000)
    await expect(
      scoreCandidates(deps, {
        actor: ACTOR,
        candidate_ids: Array.from({ length: MAX_IDS + 1 }, (_, i) => `c${i}`),
      })
    ).rejects.toMatchObject({ code: "invalid_request" })
    await store.releaseRunLock(token!)
  })
})
