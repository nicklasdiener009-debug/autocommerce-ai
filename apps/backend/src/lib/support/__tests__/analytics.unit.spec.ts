import fc from "fast-check"
import {
  computeSupportAnalytics,
  loadSupportAnalytics,
  percentile,
  type AnalyticsCase,
  type AnalyticsEvent,
  type AnalyticsMessage,
  type SupportReader,
} from "../analytics"

/** AG-010-02 support analytics: labels, rates in bp, no personal data. Synthetic data only. */

const T0 = new Date("2026-12-01T00:00:00Z")
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
const window = { from: T0, to: at(60 * 24 * 7) }
const NOW = at(60 * 24 * 8)

const kase = (
  id: string,
  over: Partial<AnalyticsCase> = {}
): AnalyticsCase => ({
  id,
  language: "en",
  category: "order_status",
  status: "open",
  escalation_reasons: [],
  created_at: at(10),
  ...over,
})
const approved = (case_id: string, minutes: number): AnalyticsMessage => ({
  case_id,
  direction: "outbound_approved",
  approved_at: at(minutes),
  rejected_at: null,
})
const draft = (case_id: string, rejected = false): AnalyticsMessage => ({
  case_id,
  direction: "outbound_draft",
  approved_at: null,
  rejected_at: rejected ? at(30) : null,
})

describe("computeSupportAnalytics", () => {
  it("counts volume, response times, escalations and draft approvals", () => {
    const cases = [
      kase("c1", { category: "shipping", language: "nl" }),
      kase("c2", { category: null, language: "de", status: "escalated" }),
      kase("c3", { escalation_reasons: ["manual_review"] }),
      kase("c4"),
      kase("old", { created_at: at(-10) }),
    ]
    const messages: AnalyticsMessage[] = [
      approved("c1", 70),
      approved("c1", 20), // earlier approval wins
      approved("c3", 130),
      draft("c4", true),
      draft("c4"),
      {
        case_id: "c4",
        direction: "inbound",
        approved_at: null,
        rejected_at: null,
      },
      approved("old", 5),
    ]
    const events: AnalyticsEvent[] = [
      { case_id: "c4", type: "escalated" },
      { case_id: "old", type: "escalated" },
    ]
    const r = computeSupportAnalytics({
      window,
      cases,
      messages,
      events,
      complete: true,
      now: NOW,
    })
    expect(r.cases_total).toEqual({ value: 4, label: "actual" })
    expect(r.volume_by_category.rows).toEqual([
      { key: "order_status", count: 2 },
      { key: "shipping", count: 1 },
      { key: "unclassified", count: 1 },
    ])
    expect(r.volume_by_language.rows).toEqual([
      { key: "en", count: 2 },
      { key: "de", count: 1 },
      { key: "nl", count: 1 },
    ])
    expect(r.time_to_first_response).toMatchObject({
      responded_cases: 2,
      awaiting_cases: 2,
      median_seconds: { value: 600, label: "actual" },
      p90_seconds: { value: 7200, label: "actual" },
    })
    // c2 status, c3 reasons, c4 event = 3 of 4.
    expect(r.escalation_rate_bp).toEqual({
      value: 7500,
      label: "actual",
      escalated_cases: 3,
    })
    // 3 approved, 1 rejected, 1 pending (the old case is outside the window).
    expect(r.draft_approval_rate_bp).toEqual({
      value: 7500,
      label: "actual",
      approved: 3,
      rejected: 1,
      pending: 1,
    })
    expect(r.window).toEqual({
      from: T0.toISOString(),
      to: window.to.toISOString(),
    })
    expect(r.generated_at).toBe(NOW.toISOString())
  })

  it("labels an empty window unknown and nothing-yet metrics pending", () => {
    const empty = computeSupportAnalytics({
      window,
      cases: [],
      messages: [],
      events: [],
      complete: true,
      now: NOW,
    })
    expect(empty.cases_total).toEqual({ value: 0, label: "actual" })
    expect(empty.volume_by_category).toEqual({
      rows: [],
      label: "unknown",
      reason: "no_cases_in_window",
    })
    expect(empty.escalation_rate_bp.label).toBe("unknown")
    expect(empty.time_to_first_response.median_seconds.label).toBe("unknown")
    expect(empty.draft_approval_rate_bp.value).toBeNull()

    const quiet = computeSupportAnalytics({
      window,
      cases: [kase("c1")],
      messages: [],
      events: [],
      complete: true,
      now: NOW,
    })
    expect(quiet.time_to_first_response.median_seconds).toEqual({
      value: null,
      label: "pending",
      reason: "no_approved_response",
    })
    expect(quiet.draft_approval_rate_bp).toMatchObject({
      value: null,
      label: "pending",
      reason: "no_decided_draft",
    })
    expect(quiet.escalation_rate_bp.value).toBe(0)
  })

  it("labels capped reads incomplete", () => {
    const r = computeSupportAnalytics({
      window,
      cases: [kase("c1")],
      messages: [approved("c1", 11)],
      events: [],
      complete: false,
      now: NOW,
    })
    expect(r.cases_total).toEqual({
      value: 1,
      label: "incomplete",
      reason: "case_read_capped",
    })
    expect(r.volume_by_language.label).toBe("incomplete")
    expect(r.time_to_first_response.median_seconds).toMatchObject({
      value: 60,
      label: "incomplete",
    })
    const e = computeSupportAnalytics({
      window,
      cases: [],
      messages: [],
      events: [],
      complete: false,
      now: NOW,
    })
    expect(e.cases_total.label).toBe("incomplete")
  })

  it("clamps an approval recorded before creation to zero", () => {
    const r = computeSupportAnalytics({
      window,
      cases: [kase("c1", { created_at: at(30) })],
      messages: [approved("c1", 20)],
      events: [],
      complete: true,
      now: NOW,
    })
    expect(r.time_to_first_response.median_seconds.value).toBe(0)
  })

  it("property: rates stay within 0..10000 bp and output carries no ids", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            esc: fc.boolean(),
            approved: fc.nat(3),
            rejected: fc.nat(3),
          }),
          { minLength: 1, maxLength: 30 }
        ),
        (rows) => {
          const cases = rows.map((r, i) =>
            kase(`case_secret_${i}`, { status: r.esc ? "escalated" : "open" })
          )
          const messages = rows.flatMap((r, i) => [
            ...Array.from({ length: r.approved }, () =>
              approved(`case_secret_${i}`, 20)
            ),
            ...Array.from({ length: r.rejected }, () =>
              draft(`case_secret_${i}`, true)
            ),
          ])
          const out = computeSupportAnalytics({
            window,
            cases,
            messages,
            events: [],
            complete: true,
            now: NOW,
          })
          const esc = out.escalation_rate_bp.value!
          expect(esc >= 0 && esc <= 10_000).toBe(true)
          const ap = out.draft_approval_rate_bp.value
          if (ap !== null) expect(ap >= 0 && ap <= 10_000).toBe(true)
          expect(JSON.stringify(out)).not.toContain("case_secret")
        }
      ),
      { numRuns: 100 }
    )
  })

  it("percentile uses the nearest rank", () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2)
    expect(percentile([1, 2, 3, 4], 90)).toBe(4)
    expect(percentile([5], 1)).toBe(5)
    expect(() => percentile([], 50)).toThrow()
  })
})

describe("loadSupportAnalytics", () => {
  const reader = (
    all: AnalyticsCase[]
  ): SupportReader & { pages: number[]; reads: string[] } => {
    const pages: number[] = []
    const reads: string[] = []
    const sorted = [...all].sort(
      (a, b) => b.created_at.getTime() - a.created_at.getTime()
    )
    return {
      pages,
      reads,
      async listCases(_s, _f, page) {
        pages.push(page.offset ?? 0)
        const o = page.offset ?? 0
        return {
          cases: sorted.slice(o, o + (page.limit ?? 100)),
          count: sorted.length,
        }
      },
      async getCase(_s, id) {
        reads.push(id)
        const c = all.find((x) => x.id === id)!
        return {
          ...c,
          messages: id === "in_1" ? [approved(id, 25)] : [draft(id)],
          events: id === "in_2" ? [{ case_id: id, type: "escalated" }] : [],
        }
      },
    }
  }

  it("reads only the window, newest first, across pages", async () => {
    const all = [
      kase("future", { created_at: at(60 * 24 * 9) }),
      ...Array.from({ length: 150 }, (_, i) =>
        kase(`in_${i}`, { created_at: at(60 * 24 * 6 - i) })
      ),
      kase("before", { created_at: at(-1) }),
      kase("before2", { created_at: at(-2) }),
    ]
    const r = reader(all)
    const out = await loadSupportAnalytics(r, "sc_a", window, { now: NOW })
    expect(out.cases_total).toEqual({ value: 150, label: "actual" })
    expect(r.reads).not.toContain("future")
    expect(r.reads).not.toContain("before")
    expect(r.pages).toEqual([0, 100])
    expect(out.time_to_first_response.responded_cases).toBe(1)
    expect(out.escalation_rate_bp.escalated_cases).toBe(1)
  })

  it("stops at the cap and labels the result incomplete", async () => {
    const all = Array.from({ length: 20 }, (_, i) =>
      kase(`in_${i}`, { created_at: at(100 + i) })
    )
    const r = reader(all)
    const out = await loadSupportAnalytics(r, "sc_a", window, { maxCases: 5 })
    expect(out.cases_total).toMatchObject({ value: 5, label: "incomplete" })
    expect(r.reads).toHaveLength(5)
  })

  it("handles a short last page, null reasons and refuses an empty window", async () => {
    const r = reader([kase("in_1", { escalation_reasons: undefined as never })])
    const out = await loadSupportAnalytics(r, "sc_a", window)
    expect(out.cases_total.value).toBe(1)
    await expect(
      loadSupportAnalytics(r, "sc_a", { from: T0, to: T0 })
    ).rejects.toThrow("invalid_window")
  })
})
