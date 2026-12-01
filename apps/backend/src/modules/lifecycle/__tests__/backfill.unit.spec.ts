import { LifecycleError } from "../errors"
import {
  BACKFILL_ACTOR,
  BACKFILL_RULE_VERSION,
  isNormalised,
  planBackfill,
  runBackfill,
  type BackfillLink,
  type BackfillPorts,
} from "../backfill"
import { checkTransition, type LifecycleState } from "../rules"
import type { TransitionInput } from "../service"

const link = (id: string, over: Partial<BackfillLink> = {}): BackfillLink => ({
  id,
  product_id: `prod_${id}`,
  content_hash: "sha",
  last_run_id: "ssrun_1",
  last_result: "applied",
  quarantine: null,
  ...over,
})

/** In-memory lifecycle store that applies the real gate rules. */
function fakePorts(links: BackfillLink[], runs = new Set(["ssrun_1"])) {
  const events: TransitionInput[] = []
  const state = new Map<string, LifecycleState>()
  const ports: BackfillPorts & {
    events: TransitionInput[]
    state: typeof state
  } = {
    events,
    state,
    links: async (after, limit) =>
      [...links]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .filter((l) => after === null || l.id > after)
        .slice(0, limit),
    existingRuns: async (ids) => new Set(ids.filter((i) => runs.has(i))),
    currentStates: async (ids) =>
      new Map(ids.filter((i) => state.has(i)).map((i) => [i, state.get(i)!])),
    recordTransition: async (t) => {
      checkTransition(state.get(t.link_id) ?? null, t.from, t.to)
      events.push(t)
      state.set(t.link_id, t.to)
      return t
    },
  }
  return ports
}

describe("lifecycle back-fill (section 5.1)", () => {
  it("state 2 needs a product, applied content and no quarantine or failure", () => {
    expect(isNormalised(link("a"))).toBe(true)
    expect(isNormalised(link("a", { product_id: null }))).toBe(false)
    expect(isNormalised(link("a", { content_hash: null }))).toBe(false)
    expect(isNormalised(link("a", { quarantine: ["bad_gtin"] }))).toBe(false)
    expect(isNormalised(link("a", { quarantine: [] }))).toBe(true)
    expect(isNormalised(link("a", { last_result: "quarantined" }))).toBe(false)
    expect(isNormalised(link("a", { last_result: "failed" }))).toBe(false)
    expect(isNormalised(link("a", { last_result: "blocked" }))).toBe(false)
    expect(isNormalised(link("a", { last_result: "no_change" }))).toBe(true)
  })

  it("plans 1 then 2 with system actor and run or link evidence", () => {
    const plan = planBackfill(link("a"), null, () => true)
    expect(plan.map((t) => [t.from, t.to, t.evidence_ref])).toEqual([
      [null, 1, "ssrun_1"],
      [1, 2, "a"],
    ])
    expect(plan[0].actor).toEqual(BACKFILL_ACTOR)
    expect(plan[0].rule_version).toBe(BACKFILL_RULE_VERSION)
    expect(plan[0].product_id).toBe("prod_a")
    // Unknown run report: the link is the evidence.
    expect(planBackfill(link("a"), null, () => false)[0].evidence_ref).toBe("a")
    expect(
      planBackfill(link("a", { last_run_id: null }), null, () => true)[0]
        .evidence_ref
    ).toBe("a")
  })

  it("never moves a record back or past state 2", () => {
    expect(planBackfill(link("a"), 2 as LifecycleState, () => true)).toEqual([])
    expect(planBackfill(link("a"), 5 as LifecycleState, () => true)).toEqual([])
    expect(
      planBackfill(
        link("a", { quarantine: ["x"] }),
        2 as LifecycleState,
        () => true
      )
    ).toEqual([])
    expect(
      planBackfill(link("a", { product_id: null }), null, () => true).map(
        (t) => t.to
      )
    ).toEqual([1])
    expect(
      planBackfill(link("a"), 1 as LifecycleState, () => true).map((t) => t.to)
    ).toEqual([2])
  })

  it("is idempotent across pages: a second run writes nothing", async () => {
    const links = [
      link("a"),
      link("b", { product_id: null }),
      link("c", { last_run_id: "ssrun_gone" }),
      link("d", { quarantine: ["x"] }),
      link("e"),
    ]
    const ports = fakePorts(links)
    const first = await runBackfill(ports, 2)
    expect(first).toEqual({
      links: 5,
      written: { to_1: 5, to_2: 3 },
      conflicts: 0,
    })
    expect(ports.events.find((e) => e.link_id === "c")!.evidence_ref).toBe("c")
    const before = ports.events.length
    const second = await runBackfill(ports, 2)
    expect(second).toEqual({
      links: 5,
      written: { to_1: 0, to_2: 0 },
      conflicts: 0,
    })
    expect(ports.events.length).toBe(before)
  })

  it("moves 1 -> 2 later, when the link has become normalised", async () => {
    const links = [link("a", { content_hash: null })]
    const ports = fakePorts(links)
    await runBackfill(ports)
    expect(ports.state.get("a")).toBe(1)
    links[0].content_hash = "sha"
    expect((await runBackfill(ports)).written).toEqual({ to_1: 0, to_2: 1 })
    expect(ports.state.get("a")).toBe(2)
  })

  it("counts a concurrent move as a conflict and rethrows other errors", async () => {
    const ports = fakePorts([link("a"), link("b")])
    const real = ports.recordTransition
    ports.recordTransition = async (t) => {
      if (t.link_id === "a")
        throw new LifecycleError("gate_not_met", 409, "moved")
      return real(t)
    }
    const r = await runBackfill(ports)
    expect(r.conflicts).toBe(1)
    expect(r.written).toEqual({ to_1: 1, to_2: 1 })
    ports.recordTransition = async () => {
      throw new Error("db down")
    }
    await expect(runBackfill(ports)).rejects.toThrow("db down")
  })

  it("handles an empty table", async () => {
    expect(await runBackfill(fakePorts([]))).toEqual({
      links: 0,
      written: { to_1: 0, to_2: 0 },
      conflicts: 0,
    })
  })
})
