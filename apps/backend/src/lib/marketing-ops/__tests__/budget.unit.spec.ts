import fc from "fast-check"
import {
  MAX_CAMPAIGN_DAYS,
  addDays,
  allowedDaily,
  assertCampaignRange,
  assertDay,
  budgetFindings,
  closeOpenVersions,
  currentVersion,
  dayOf,
  daysInRange,
  openVersion,
  reservationFor,
  settleVersion,
  type BudgetVersion,
} from "../budget"
import { createMockAdapter } from "../../marketing-channels/mock"
import {
  createGov,
  gov,
  spec,
} from "../../marketing-channels/__tests__/adapter-contract"

const day = (
  d: string,
  amount: number,
  label: "actual" | "pending" = "actual"
) => ({ day: d, amount_minor: amount, currency: "eur", label })
const v1 = () =>
  openVersion([], {
    governance_key: "k:attempt:1",
    from: "2026-12-01",
    to: "2026-12-10",
    daily_minor: 1000,
    currency: "eur",
  })

describe("budget versions", () => {
  it("days and ranges", () => {
    expect(daysInRange("2026-12-01", "2026-12-01")).toBe(1)
    expect(daysInRange("2026-12-02", "2026-12-01")).toBe(0)
    expect(daysInRange("2026-02-27", "2026-03-02")).toBe(4)
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(dayOf(new Date("2026-12-11T23:59:59Z"))).toBe("2026-12-11")
    expect(() => assertDay("2026-13-01")).toThrow("invalid_day")
    expect(() => assertDay("11-12-2026")).toThrow()
    expect(() => assertCampaignRange("2026-12-02", "2026-12-01")).toThrow(
      "end before start"
    )
    expect(() =>
      assertCampaignRange(
        "2026-01-01",
        addDays("2026-01-01", MAX_CAMPAIGN_DAYS)
      )
    ).toThrow("too long")
    expect(() =>
      assertCampaignRange(
        "2026-01-01",
        addDays("2026-01-01", MAX_CAMPAIGN_DAYS - 1)
      )
    ).not.toThrow()
    expect(() => reservationFor(-1, "2026-12-01", "2026-12-01")).toThrow(
      "invalid_daily_minor"
    )
    expect(() => reservationFor(1.5, "2026-12-01", "2026-12-01")).toThrow(
      "invalid_daily_minor"
    )
  })

  it.each(["2026-02-29", "2024-02-30", "2100-02-29", "2026-04-31"])(
    "rejects %s instead of rolling it into the next month",
    (date) => {
      expect(() => assertDay(date)).toThrow("invalid_day")
      expect(() => assertDay(date, "launch")).toThrow("invalid_launch")
    }
  )

  it.each([
    ["2026-04-31", "2026-05-02", "invalid_from"],
    ["2026-02-28", "2026-02-29", "invalid_to"],
  ])("rejects campaign range %s through %s", (from, to, error) => {
    expect(() => assertCampaignRange(from, to)).toThrow(error)
  })

  it.each([
    ["2100-02-29", "2100-03-01", "invalid_from"],
    ["2026-06-30", "2026-06-31", "invalid_to"],
  ])("refuses a reservation from %s through %s", (from, to, error) => {
    expect(() => reservationFor(100, from, to)).toThrow(error)
  })

  it.each(["2000", "2024"])("counts leap day once in %s", (year) => {
    const leap = `${year}-02-29`
    const end = `${year}-03-01`
    expect(assertDay(leap)).toBe(leap)
    expect(addDays(leap, 1)).toBe(end)
    expect(() => assertCampaignRange(leap, end)).not.toThrow()
    expect(reservationFor(100, `${year}-02-28`, end)).toBe(300)
  })

  it("opens a version reserving daily × days and cuts earlier ones without overlap", () => {
    const [v] = v1()
    expect(v).toMatchObject({
      n: 1,
      reserved_minor: 10_000,
      state: "committed",
      confirmed_minor: null,
      closed_on: null,
    })
    const after = openVersion(v1(), {
      governance_key: "k:attempt:2",
      from: "2026-12-05",
      to: "2026-12-10",
      daily_minor: 2000,
      currency: "eur",
    })
    expect(after[0]).toMatchObject({
      to: "2026-12-04",
      closed_on: "2026-12-05",
    })
    expect(after[1]).toMatchObject({
      n: 2,
      from: "2026-12-05",
      reserved_minor: 12_000,
    })
    expect(currentVersion(after, "2026-12-06")?.n).toBe(2)
    expect(currentVersion(after, "2026-12-03")?.n).toBe(1)
    expect(currentVersion(after, "2026-12-11")).toBeNull()
    expect(
      currentVersion([{ ...after[1], state: "released" }], "2026-12-06")
    ).toBeNull()
  })

  it("closing keeps the day of the change covered for drift", () => {
    const closed = closeOpenVersions(v1(), "2026-12-04", "2026-12-04")
    expect(closed[0]).toMatchObject({
      to: "2026-12-04",
      closed_on: "2026-12-04",
    })
    expect(closeOpenVersions(closed, "2026-12-08", "2026-12-08")[0]).toEqual(
      closed[0]
    )
    const resumed = openVersion(closed, {
      governance_key: "k:attempt:2",
      from: "2026-12-04",
      to: "2026-12-10",
      daily_minor: 500,
      currency: "eur",
    })
    expect(resumed[0]).toMatchObject({
      to: "2026-12-03",
      closed_on: "2026-12-04",
    })
    // The day of the pause allows the higher of the two budgets.
    expect(allowedDaily(resumed, "2026-12-04")).toEqual({
      daily_minor: 1000,
      currency: "eur",
    })
    expect(allowedDaily(resumed, "2026-12-05")).toEqual({
      daily_minor: 500,
      currency: "eur",
    })
    expect(allowedDaily(resumed, "2026-11-30")).toBeNull()
  })

  it("settles only after the range ended and the provider reports it final", () => {
    const [v] = v1()
    expect(settleVersion(v, null, "2026-12-10")).toEqual({
      action: "wait",
      reason: "range_open",
    })
    expect(settleVersion(v, null, "2026-12-11")).toEqual({
      action: "wait",
      reason: "spend_pending",
    })
    expect(
      settleVersion(
        v,
        { days: [], complete: false, currency: "eur" },
        "2026-12-11"
      )
    ).toEqual({ action: "wait", reason: "spend_pending" })
    expect(
      settleVersion(
        v,
        { days: [], complete: true, currency: "usd" },
        "2026-12-11"
      )
    ).toEqual({ action: "wait", reason: "spend_pending" })
    expect(
      settleVersion(
        v,
        {
          days: [
            day("2026-11-30", 99),
            day("2026-12-01", 1000),
            day("2026-12-10", 1200),
          ],
          complete: true,
          currency: "eur",
        },
        "2026-12-11"
      )
    ).toEqual({ action: "confirm", amount_minor: 2200 })
    expect(
      settleVersion({ ...v, state: "confirmed" }, null, "2026-12-11")
    ).toEqual({ action: "none" })
    expect(
      settleVersion({ ...v, to: "2026-11-30" }, null, "2026-12-01")
    ).toEqual({ action: "confirm", amount_minor: 0 })
  })

  it("flags budget mismatch, spend over the day's budget and uncovered spend", () => {
    const vs = v1()
    expect(
      budgetFindings(
        vs,
        { budget: { daily_minor: 1000, currency: "eur" } },
        [day("2026-12-02", 1000)],
        "2026-12-03"
      )
    ).toEqual([])
    expect(
      budgetFindings(
        vs,
        { budget: { daily_minor: 1500, currency: "eur" } },
        [],
        "2026-12-03"
      ).map((f) => f.code)
    ).toEqual(["budget_mismatch"])
    expect(
      budgetFindings(vs, null, [day("2026-12-02", 1001)], "2026-12-03").map(
        (f) => f.code
      )
    ).toEqual(["spend_over_budget"])
    expect(
      budgetFindings(
        vs,
        null,
        [day("2026-12-12", 5), day("2026-12-13", 5)],
        "2026-12-13"
      )
    ).toEqual([
      {
        code: "spend_over_budget",
        severity: "critical",
        suggested_state: "paused",
        exception_kind: "budget_overrun",
      },
    ])
    expect(
      budgetFindings(vs, null, [day("2026-12-12", 0)], "2026-12-13")
    ).toEqual([])
  })

  it("property: settlement ranges never overlap and reservations stay integer", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            offset: fc.integer({ min: 0, max: 30 }),
            daily: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 8 }
        ),
        (steps) => {
          let vs: BudgetVersion[] = []
          let from = "2026-12-01"
          for (const s of steps) {
            from = addDays(from, s.offset)
            vs = openVersion(vs, {
              governance_key: `k:${vs.length}`,
              from,
              to: "2027-02-28",
              daily_minor: s.daily,
              currency: "eur",
            })
          }
          for (let i = 0; i < vs.length; i++) {
            if (!Number.isSafeInteger(vs[i].reserved_minor)) return false
            for (let j = i + 1; j < vs.length; j++) {
              const a = vs[i]
              const b = vs[j]
              if (
                a.from <= a.to &&
                b.from <= b.to &&
                a.from <= b.to &&
                b.from <= a.to
              )
                return false
            }
          }
          return true
        }
      )
    )
  })
})

describe("mock adapter budget transitions raise no false spend_over_budget", () => {
  const H = 3_600_000
  const D = 24 * H
  async function run(
    steps: (x: any) => Promise<void>,
    versions: (x: any) => any[]
  ) {
    let t = Date.parse("2026-12-01T10:00:00Z")
    const a = createMockAdapter("google_ads", {
      now: () => new Date(t),
      spend_delay_s: 0,
    })
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    const x = { a, s, ref, ack, advance: (ms: number) => (t += ms) }
    const budget = (n: number) =>
      a.updateBudget(
        ref,
        { daily_minor: n, currency: "eur" },
        gov("update_budget", {
          resource_id: s.campaign_id,
          idempotency_key: s.idempotency_key,
          amount_minor: n,
          currency: "eur",
        })
      )
    Object.assign(x, { budget })
    await steps(x)
    const r = await a.getSpend(ack, { from: "2026-12-01", to: "2026-12-06" })
    const snap = await a.getStatus(ack)
    const codes = budgetFindings(versions(x), snap, r.days, "2026-12-07").map(
      (f) => f.code
    )
    return { codes, amounts: r.days.map((d) => d.amount_minor), days: r.days }
  }
  const v = (daily: number, from: string, to: string, closed?: string) => ({
    ...openVersion([], {
      governance_key: "k",
      from,
      to,
      daily_minor: daily,
      currency: "eur",
    })[0],
    closed_on: closed ?? null,
  })

  it("budget increase mid-campaign (regression)", async () => {
    // 1000/day Dec 1-2, raised to 3000 on Dec 3: earlier days must not report 3000.
    const out = await run(
      async (x) => {
        x.advance(2 * D) // Dec 3 10:00
        await x.budget(3000)
        x.advance(3 * D)
      },
      () => {
        const old = v(1000, "2026-12-01", "2026-12-02", "2026-12-03")
        const next = { ...v(3000, "2026-12-03", "2026-12-10"), n: 2 }
        return [old, next]
      }
    )
    expect(out.codes).toEqual([])
    // Dec 1-2 at 1000 (old budget), Dec 3 (day of change) 3000, Dec 4-5 3000
    expect(out.amounts).toEqual([1000, 1000, 3000, 3000, 3000])
  })

  it("budget decrease", async () => {
    const out = await run(
      async (x) => {
        x.advance(2 * D)
        await x.budget(400)
        x.advance(3 * D)
      },
      () => [
        v(1000, "2026-12-01", "2026-12-02", "2026-12-03"),
        { ...v(400, "2026-12-03", "2026-12-10"), n: 2 },
      ]
    )
    expect(out.codes).toEqual([])
    // Day of change keeps the higher old budget; later days are capped at 400.
    expect(out.amounts).toEqual([1000, 1000, 1000, 400, 400])
  })

  it("pause and resume", async () => {
    const out = await run(
      async (x) => {
        x.advance(D)
        await x.a.pause(x.ack)
        x.advance(2 * D)
        await x.a.resume(x.ref, createGov(x.s))
        x.advance(3 * D)
      },
      () => [v(1000, "2026-12-01", "2026-12-10")]
    )
    expect(out.codes).toEqual([])
    // Dec 1 active, Dec 2-3 paused (Dec 2 partly active), resumed Dec 4: unchanged 1000/day.
    expect(out.amounts.every((n: number) => n === 1000)).toBe(true)
  })

  it("exact-equal spend on the day of an increase is not flagged", async () => {
    const out = await run(
      async (x) => {
        x.advance(2 * D)
        await x.budget(3000)
        x.advance(3 * D)
      },
      () => [
        v(1000, "2026-12-01", "2026-12-02", "2026-12-03"),
        { ...v(3000, "2026-12-03", "2026-12-10"), n: 2 },
      ]
    )
    expect(out.amounts[2]).toBe(3000) // equals the allowed 3000 exactly
    expect(out.codes).toEqual([])
  })

  it("a real overspend after a budget change still raises spend_over_budget", async () => {
    const out = await run(
      async (x) => {
        x.advance(2 * D)
        await x.budget(3000)
        x.advance(3 * D)
      },
      () => [
        v(1000, "2026-12-01", "2026-12-02", "2026-12-03"),
        { ...v(3000, "2026-12-03", "2026-12-10"), n: 2 },
      ]
    )
    expect(out.codes).toEqual([])
    // Provider reports more than any version allowed: 1500 on Dec 1 (allowed 1000) and 3001 on Dec 4.
    const versions = [
      v(1000, "2026-12-01", "2026-12-02", "2026-12-03"),
      { ...v(3000, "2026-12-03", "2026-12-10"), n: 2 },
    ]
    const over = (d: string, n: number) => ({
      ...out.days[0],
      day: d,
      amount_minor: n,
    })
    const snap = { budget: { daily_minor: 3000, currency: "eur" } }
    for (const bad of [over("2026-12-01", 1500), over("2026-12-04", 3001)]) {
      expect(
        budgetFindings(versions, snap, [bad], "2026-12-07").map((f) => f.code)
      ).toContain("spend_over_budget")
    }
    expect(
      budgetFindings(versions, snap, [over("2026-12-04", 3000)], "2026-12-07")
    ).toEqual([])
  })
})
