import { render } from "../templates"
import { assembleDigest } from "../../../lib/owner-digest/assemble"

const BAD = /undefined|NaN|\[object|\{\{|\}\}|\$\{/
const opts = { envLabel: "TEST", supportContact: "help@shop.example" }

describe("owner digest render", () => {
  it("renders subject, text and escaped html", async () => {
    const digest = await assembleDigest(
      {
        stores: async () => ["st_<a>"],
        markets: () => ["nl"],
        measurement: async () => ({
          test_data: true,
          products: [
            {
              revenue: "123456",
              contribution_complete_lines: "-250",
              complete_lines: 1,
              total_lines: 1,
              paid_orders: 2,
            },
          ],
        }),
        ledger: async () => ({ entries: [], truncated: false }),
        exceptions: async () => ({ open: 2, high_open: 1 }),
        cases: async () => [],
        pendingApprovals: async () => ({ count: 1, truncated: false }),
        alerts: async () => [{ rule: "r", severity: "SEV2", summary: "x <b>" }],
        pauses: async () => [],
      },
      new Date("2026-12-14T06:00:00Z")
    )
    const r = render("owner-digest", digest as never, opts)
    expect(r.subject).toBe(
      "[TEST] Weekly business digest 2026-12-07 to 2026-12-13"
    )
    expect(r.text).toContain("revenue EUR 1234.56, contribution -EUR 2.50")
    expect(r.text).toContain("Pause states: none active")
    expect(r.html).toContain("st_&lt;a&gt;")
    expect(r.html).not.toContain("<b>")
    expect(r.text + r.html + r.subject).not.toMatch(BAD)
  })

  it("says the store list is unknown, not 'No stores', when it failed", async () => {
    const digest = await assembleDigest(
      {
        stores: async () => {
          throw new Error("x")
        },
        alerts: async () => [],
        pauses: async () => [],
      } as never,
      new Date("2026-12-14T06:00:00Z")
    )
    const r = render("owner-digest", digest as never, opts)
    expect(r.text).toContain("Stores: unknown")
    expect(r.text).not.toContain("No stores.")
  })
})
