import { COMMERCE_CEO_MODULE } from "../../../modules/commerce-ceo"
import { generateReport, periodFor } from "../reports"

/** AG-015-11: report generation reads state, decisions and cycles, then stores one labelled record. */

const STORE = "acstore_rep"
const NOW = new Date("2026-12-11T12:00:00Z")
const ACTOR = { type: "system" as const, id: "job_report" }

function setup() {
  const saved: unknown[][] = []
  const ranges: unknown[] = []
  const ceo = {
    listDecisions: async (_s: string, range: unknown, page: unknown) => {
      ranges.push({ decisions: range, page })
      return { decisions: [], count: 0 }
    },
    listCycles: async (_s: string, range: unknown, page: unknown) => {
      ranges.push({ cycles: range, page })
      return { cycles: [] }
    },
    countOpenProposals: async () => 3,
    saveReport: async (...a: unknown[]) => {
      saved.push(a)
      return { report: { id: "rep_1" }, created: true }
    },
  }
  // No state sources are registered: every source reads as unavailable, and
  // the report must still be built and say so.
  const container = {
    resolve: (k: string) => {
      if (k === COMMERCE_CEO_MODULE) return ceo
      throw new Error(`not registered: ${k}`)
    },
  }
  return { container, saved, ranges }
}

describe("generateReport", () => {
  it("builds the report for the period and stores it under the idempotency key", async () => {
    const s = setup()
    const period = periodFor("daily", NOW)
    const out = await generateReport(
      s.container,
      { store_id: STORE, kind: "daily", period, idempotency_key: "k1" },
      ACTOR,
      NOW
    )
    expect(out).toEqual({ report: { id: "rep_1" }, created: true })
    const [input, actor] = s.saved[0] as [Record<string, any>, unknown]
    expect(actor).toBe(ACTOR)
    expect(input).toMatchObject({
      store_id: STORE,
      kind: "daily",
      period,
      idempotency_key: "k1",
    })
    expect(input.body).toMatchObject({ kind: "daily", store_id: STORE })
    expect(JSON.stringify(input.body)).toContain("3")
  })

  it("reads decisions and cycles of exactly the report period, capped at 100", async () => {
    const s = setup()
    const period = periodFor("weekly", NOW)
    await generateReport(
      s.container,
      { store_id: STORE, kind: "weekly", period, idempotency_key: "k2" },
      ACTOR,
      NOW
    )
    const range = { from: period.start, to: period.end }
    expect(s.ranges).toEqual(
      expect.arrayContaining([
        { decisions: range, page: { limit: 100 } },
        { cycles: range, page: { limit: 100 } },
      ])
    )
  })

  it("a weekly period starts on Monday", () => {
    const p = periodFor("weekly", NOW) // Friday 11 Dec 2026
    expect(p.start.toISOString()).toBe("2026-12-07T00:00:00.000Z")
    expect(p.end.toISOString()).toBe("2026-12-14T00:00:00.000Z")
  })
})
