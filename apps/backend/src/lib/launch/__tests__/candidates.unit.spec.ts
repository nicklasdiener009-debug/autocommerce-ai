import { listCandidates, type CandidatePorts } from "../candidates"

const links = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: `l${String(from + i).padStart(3, "0")}`,
    product_id: `p${from + i}`,
  }))

function ports(
  all: { id: string; product_id: string | null }[],
  state: (id: string) => number | undefined,
  live: (id: string) => boolean = () => false
): CandidatePorts & { liveCalls: string[][] } {
  const liveCalls: string[][] = []
  return {
    liveCalls,
    listLinks: async ({ skip, take }) => all.slice(skip, skip + take),
    states: async (ids) =>
      new Map(
        ids.flatMap((i) =>
          state(i) === undefined ? [] : [[i, state(i)!] as [string, number]]
        )
      ),
    liveLinks: async (ids) => (liveCalls.push(ids), new Set(ids.filter(live))),
  }
}

describe("listCandidates", () => {
  it("keeps evaluated, not-live products and skips the rest", async () => {
    const all = [...links(4), { id: "lnull", product_id: null }]
    const p = ports(
      all,
      (id) =>
        ({ l000: 4, l001: 3, l002: 7, l003: undefined, lnull: 5 })[
          id as "l000"
        ],
      (id) => id === "l002"
    )
    const r = await listCandidates(p, "s1", { limit: 10, offset: 0 })
    expect(r).toEqual({
      candidates: [{ link_id: "l000", product_id: "p0", lifecycle_state: 4 }],
      next_offset: null,
    })
    // one live read for the chunk; links below state 4 or without a product are not in it
    expect(p.liveCalls).toEqual([["l000", "l002"]])
  })

  it("pages: a full page returns the position right after the last link read", async () => {
    const all = links(120)
    const p = ports(all, () => 5)
    const first = await listCandidates(p, "s1", { limit: 3, offset: 0 })
    expect(first.candidates.map((c) => c.link_id)).toEqual([
      "l000",
      "l001",
      "l002",
    ])
    expect(first.next_offset).toBe(3)
    const second = await listCandidates(p, "s1", {
      limit: 3,
      offset: first.next_offset!,
    })
    expect(second.candidates.map((c) => c.link_id)).toEqual([
      "l003",
      "l004",
      "l005",
    ])
  })

  it("scans past many ineligible links but stops after a bounded number of rounds", async () => {
    const all = links(1000)
    const p = ports(all, (id) => (id === "l120" ? 6 : 2))
    const r = await listCandidates(p, "s1", { limit: 5, offset: 0 })
    expect(r.candidates.map((c) => c.link_id)).toEqual(["l120"])
    expect(r.next_offset).toBe(300) // 6 rounds of 50, not the whole catalogue
    const rest = await listCandidates(p, "s1", { limit: 5, offset: 950 })
    expect(rest.next_offset).toBeNull()
  })

  it("reads liveness once per chunk of 50 links, not once per link", async () => {
    const p = ports(links(120), () => 5)
    await listCandidates(p, "s1", { limit: 200, offset: 0 })
    expect(p.liveCalls.map((c) => c.length)).toEqual([50, 50, 20])
    const none = ports(links(10), () => 2)
    await listCandidates(none, "s1", { limit: 5, offset: 0 })
    expect(none.liveCalls).toEqual([])
  })

  it("an empty catalogue has no candidates", async () => {
    expect(
      await listCandidates(
        ports([], () => 5),
        "s1",
        { limit: 5, offset: 0 }
      )
    ).toEqual({
      candidates: [],
      next_offset: null,
    })
  })
})
