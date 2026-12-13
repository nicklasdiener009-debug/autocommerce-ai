import { renderOwnerDigest } from "../templates/owner-digest"

/** B148-04: Dutch text of the weekly digest; English stays the default. */
const digest: any = {
  period: { from: "2026-12-07", to: "2026-12-13" },
  generated_at: "x",
  stores: [
    {
      store_id: "sc_a",
      markets: [
        {
          market: "nl",
          revenue_minor: "12345",
          contribution_minor: null,
          complete_lines: 0,
          total_lines: 2,
          paid_orders: 3,
          test_data: true,
        },
      ],
      refunds: { count: 1, minor_by_currency: { eur: 500 } },
      chargebacks: { count: 0, minor_by_currency: {} },
      exceptions: { open: 2, high_open: 1 },
      support: { escalated: 1, auto_handled: 0, open: 4, truncated: false },
      pending_approvals: 2,
      truncated: ["refunds"],
      unavailable: [],
    },
  ],
  active_alerts: [],
  active_pauses: [],
  unavailable: [],
}
const opts = { envLabel: "TEST", supportContact: "s@example.invalid" }

describe("owner digest language", () => {
  it("defaults to English", () => {
    const r = renderOwnerDigest(digest, opts)
    expect(r.subject).toBe(
      "[TEST] Weekly business digest 2026-12-07 to 2026-12-13"
    )
    expect(r.text).toContain("Open ops exceptions: 2 (high or critical: 1)")
    expect(r.html).toContain('lang="en"')
  })

  it("renders Dutch labels with the same numbers", () => {
    const r = renderOwnerDigest({ ...digest, language: "nl" }, opts)
    expect(r.subject).toBe(
      "[TEST] Wekelijks bedrijfsoverzicht 2026-12-07 t/m 2026-12-13"
    )
    expect(r.text).toContain(
      "omzet EUR 123.45, bijdrage onbekend (0/2 regels compleet), betaalde bestellingen 3 [testdata]"
    )
    expect(r.text).toContain("Open uitzonderingen: 2 (hoog of kritiek: 1)")
    expect(r.text).toContain(
      "Terugbetalingen (netto geld eruit): 1 (EUR 5.00) [minimaal: leeslimiet bereikt]"
    )
    expect(r.text).toContain("Pauzestatus: geen actief")
    expect(r.html).toContain('lang="nl"')
    expect(r.text).not.toMatch(/Weekly|Open ops|Support cases/)
  })

  it("ignores an unknown language value", () => {
    expect(
      renderOwnerDigest({ ...digest, language: "fr" }, opts).text
    ).toContain("Support cases")
  })
})
