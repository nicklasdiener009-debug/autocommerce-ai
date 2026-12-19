import {
  canSendToValidation,
  type FinderRow,
  latestRunByLink,
  minorRange,
  scoreToPoints,
} from "../ac-finder"
import { CC_PAGES } from "../ac-pages"
import { actions, reads } from "../ac-requests"

const row = (over: Partial<FinderRow> = {}): FinderRow => ({
  candidate_id: "c1",
  link_id: "l1",
  product_id: "p1",
  title: "Mug",
  supplier_id: "s1",
  status: "evaluated",
  lifecycle_state: 4,
  score: {
    total: 7250,
    confidence: "medium",
    computed_at: "t",
    disqualifiers: [],
  },
  cost_minor: { min: "400", max: "400" },
  price_minor: { min: "1000", max: "2000" },
  margin_bp: 6000,
  margin_note: null,
  ...over,
})

describe("product finder helpers", () => {
  it("formats score and ranges", () => {
    expect(scoreToPoints(7250)).toBe("72.5")
    const f = (m: number) => `E${m}`
    expect(minorRange({ min: "400", max: "400" }, f)).toBe("E400")
    expect(minorRange({ min: "400", max: "900" }, f)).toBe("E400 - E900")
    expect(minorRange(null, f)).toBeNull()
  })
  it("only scored, not disqualified candidates can go to validation", () => {
    expect(canSendToValidation(row())).toBe(true)
    expect(canSendToValidation(row({ score: null }))).toBe(false)
    expect(canSendToValidation(row({ status: "disqualified" }))).toBe(false)
  })
  it("keeps the newest run per link", () => {
    const run = (id: string, link_id: string, started_at: string) =>
      ({ id, link_id, started_at, effective_status: "passed" }) as any
    const m = latestRunByLink([
      run("a", "l1", "2026-01-01"),
      run("b", "l1", "2026-02-01"),
      run("c", "l2", "2026-01-01"),
    ])
    expect(m.get("l1")?.id).toBe("b")
    expect(m.get("l2")?.id).toBe("c")
  })
  it("uses existing routes only: the read and the existing validation run", () => {
    expect(reads.finder(50)).toMatchObject({
      method: "GET",
      path: "/admin/ac/research/finder",
      query: { offset: 50 },
    })
    expect(actions.validateLink("s1", "l1")).toMatchObject({
      method: "POST",
      path: "/admin/ac/validation/runs",
      body: { link_id: "l1", store_id: "s1" },
    })
  })
  it("is in the control centre navigation", () => {
    expect(CC_PAGES.some((p) => p.key === "finder")).toBe(true)
  })
})
