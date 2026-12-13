import { assembleDigest, classifyCases, lastWeek } from "../assemble"
import type { DigestPorts } from "../types"

const NOW = new Date("2026-12-14T06:00:00Z") // Monday
const ports = (over: Partial<DigestPorts> = {}): DigestPorts => ({
  stores: async () => ["st_a"],
  markets: () => ["nl", "de"],
  measurement: async (_s, market) => ({
    test_data: true,
    products: [
      {
        revenue: "1000",
        contribution_complete_lines: "300",
        complete_lines: 2,
        total_lines: 2,
        paid_orders: 2,
      },
      {
        revenue: "500",
        contribution_complete_lines: null,
        complete_lines: 0,
        total_lines: 1,
        paid_orders: market === "nl" ? 1 : 0,
      },
    ],
  }),
  ledger: async (_s, kind) => ({
    truncated: false,
    entries:
      kind === "chargeback"
        ? [{ currency: "EUR", amount_minor: -2500 }]
        : [
            { currency: "eur", amount_minor: -1000 },
            { currency: "eur", amount_minor: -500 },
          ],
  }),
  exceptions: async () => ({ open: 3, high_open: 1 }),
  cases: async () => [
    {
      status: "escalated",
      created_at: "2026-12-08T10:00:00Z",
      escalation_reasons: ["complaint"],
    },
    {
      status: "resolved",
      created_at: "2026-12-09T10:00:00Z",
      escalation_reasons: null,
    },
    {
      status: "open",
      created_at: "2026-12-10T10:00:00Z",
      escalation_reasons: null,
    },
    {
      status: "resolved",
      created_at: "2026-11-01T10:00:00Z",
      escalation_reasons: null,
    },
  ],
  pendingApprovals: async () => ({ count: 4, truncated: false }),
  alerts: async () => [
    { rule: "support_backlog", severity: "SEV2", summary: "Backlog" },
  ],
  pauses: async () => ["global"],
  ...over,
})

describe("owner digest assembly", () => {
  it("uses the last complete Monday to Sunday week", () => {
    const w = lastWeek(NOW)
    // Amsterdam midnight in winter is 23:00Z the evening before.
    expect(w.start.toISOString()).toBe("2026-12-06T23:00:00.000Z")
    expect(w.end.toISOString()).toBe("2026-12-13T23:00:00.000Z")
    expect([w.from, w.to]).toEqual(["2026-12-07", "2026-12-13"])
  })

  it("uses the Amsterdam Monday even when UTC is still Sunday", () => {
    // Sun 22:30Z is already Monday 23:30 in Amsterdam: that Monday starts a new week.
    const w = lastWeek(new Date("2026-12-13T23:30:00Z"))
    expect([w.from, w.to]).toEqual(["2026-12-07", "2026-12-13"])
  })

  it("nets a reversal against a chargeback instead of adding it", async () => {
    const d = await assembleDigest(
      ports({
        ledger: async () => ({
          truncated: false,
          entries: [
            { currency: "eur", amount_minor: -1500 },
            { currency: "eur", amount_minor: 1500 },
          ],
        }),
      }),
      NOW
    )
    expect(d.stores[0].chargebacks).toEqual({
      count: 1,
      minor_by_currency: { eur: 0 },
    })
  })

  it("flags truncated ledger and approvals", async () => {
    const d = await assembleDigest(
      ports({
        ledger: async () => ({ truncated: true, entries: [] }),
        pendingApprovals: async () => ({ count: 200, truncated: true }),
      }),
      NOW
    )
    expect(d.stores[0].truncated).toEqual(
      expect.arrayContaining(["refunds", "chargebacks", "approvals"])
    )
  })

  it("assembles revenue, contribution, refunds, chargebacks, support, approvals, pauses", async () => {
    const d = await assembleDigest(ports(), NOW)
    expect(d.period).toEqual({ from: "2026-12-07", to: "2026-12-13" })
    const s = d.stores[0]
    expect(s.markets[0]).toMatchObject({
      market: "nl",
      revenue_minor: "1500",
      contribution_minor: "300",
      paid_orders: 3,
      complete_lines: 2,
      total_lines: 3,
    })
    expect(s.refunds).toEqual({ count: 2, minor_by_currency: { eur: 1500 } })
    expect(s.chargebacks).toEqual({
      count: 1,
      minor_by_currency: { eur: 2500 },
    })
    expect(s.exceptions).toEqual({ open: 3, high_open: 1 })
    expect(s.support).toMatchObject({
      escalated: 1,
      auto_handled: 1,
      open: 1,
      truncated: false,
    })
    expect(s.pending_approvals).toBe(4)
    expect(d.active_pauses).toEqual(["global"])
    expect(d.active_alerts).toHaveLength(1)
    expect(s.unavailable).toEqual([])
  })

  it("marks a failing source unavailable instead of zero", async () => {
    const d = await assembleDigest(
      ports({
        measurement: async () => {
          throw new Error("boom")
        },
        exceptions: async () => {
          throw new Error("boom")
        },
        pauses: async () => {
          throw new Error("boom")
        },
      }),
      NOW
    )
    expect(d.stores[0].markets).toEqual([])
    expect(d.stores[0].unavailable).toEqual(
      expect.arrayContaining(["measurement.nl", "measurement.de", "exceptions"])
    )
    expect(d.unavailable).toContain("pauses")
  })

  it("keeps contribution null when no line is complete", async () => {
    const d = await assembleDigest(
      ports({
        measurement: async () => ({
          test_data: false,
          products: [
            {
              revenue: "7",
              contribution_complete_lines: null,
              complete_lines: 0,
              total_lines: 1,
              paid_orders: 1,
            },
          ],
        }),
      }),
      NOW
    )
    expect(d.stores[0].markets[0].contribution_minor).toBeNull()
  })

  it("ignores cases outside the period", () => {
    const w = lastWeek(NOW)
    expect(
      classifyCases(
        [
          {
            status: "escalated",
            created_at: "2026-01-01T00:00:00Z",
            escalation_reasons: [],
          },
        ],
        w.start,
        w.end
      )
    ).toEqual({ escalated: 0, auto_handled: 0, open: 0 })
  })
})

describe("digest carries no personal data (B151-03)", () => {
  it("scrubs e-mail addresses and long digit runs from free text, keeps counts", async () => {
    const d = await assembleDigest(
      ports({
        alerts: async () => [
          {
            rule: "support_backlog",
            severity: "SEV3",
            summary: "Jan de Vries <jan@example.nl> called +31 6 12345678 about order 100234567",
          },
        ],
        pauses: async () => ["store:anna.k@example.de"],
      }),
      NOW
    )
    const json = JSON.stringify(d)
    expect(json).not.toMatch(/@/)
    expect(json).not.toMatch(/\d{7,}/)
    expect(d.active_alerts[0].summary).toContain("[removed]")
    expect(d.active_pauses).toEqual(["[removed]"])
    expect(d.stores[0].exceptions).toEqual({ open: 3, high_open: 1 })
  })

  it("the digest shape holds only counts, minor-unit totals and ids (no name/email/address keys)", async () => {
    const d = await assembleDigest(ports(), NOW)
    const keys = new Set<string>()
    const walk = (v: unknown) => {
      if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) {
          keys.add(k)
          walk(x)
        }
    }
    walk(d)
    for (const k of keys)
      expect(k).not.toMatch(/name|e?mail|address|phone|customer|street|city|postal|ip$/i)
  })
})
