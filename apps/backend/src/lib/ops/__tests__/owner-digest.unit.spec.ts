import {
  buildWeeklyDigest,
  renderDigest,
  type DigestInput,
} from "../owner-digest"

const from = new Date("2026-12-07T00:00:00Z")
const to = new Date("2026-12-14T00:00:00Z")
const input = (o: Partial<DigestInput> = {}): DigestInput => ({
  store_id: "sc_a",
  from,
  to,
  orders: [
    {
      id: "o1",
      currency: "eur",
      total_minor: 1999,
      created_at: new Date("2026-12-08T10:00:00Z"),
    },
    {
      id: "o2",
      currency: "eur",
      total_minor: 501,
      created_at: new Date("2026-12-13T23:59:59Z"),
    },
    { id: "o3", currency: "eur", total_minor: 9999, created_at: to },
    {
      id: "o4",
      currency: "eur",
      total_minor: 9999,
      created_at: new Date("2026-12-06T23:59:59Z"),
    },
  ],
  refunds: [
    {
      id: "r1",
      currency: "eur",
      amount_minor: 500,
      created_at: new Date("2026-12-09T00:00:00Z"),
    },
  ],
  exceptions_open: 2,
  supplier_failures: [
    { supplier_id: "s2", failed_runs: 3 },
    { supplier_id: "s1", failed_runs: 0 },
    { supplier_id: "s0", failed_runs: 1 },
  ],
  ...o,
})

describe("weekly digest", () => {
  it("counts only the half-open period, sums exactly, sorts failures", () => {
    const d = buildWeeklyDigest(input())
    expect(d.orders).toEqual({
      count: 2,
      revenue: [{ currency: "eur", amount_minor: "2500" }],
    })
    expect(d.refunds.total).toEqual([{ currency: "eur", amount_minor: "500" }])
    expect(d.supplier_failures.map((s) => s.supplier_id)).toEqual(["s0", "s2"])
  })
  it("empty week", () => {
    const d = buildWeeklyDigest(
      input({
        orders: [],
        refunds: [],
        supplier_failures: [],
        exceptions_open: 0,
      })
    )
    expect(renderDigest(d, "en")).toContain("Revenue: 0")
    expect(renderDigest(d, "nl")).toContain("Leveranciersfouten: geen")
  })
  it("renders nl and en; amounts as decimals; JSON has no PII fields", () => {
    const d = buildWeeklyDigest(input())
    expect(renderDigest(d, "en")).toContain("Revenue: 25.00 EUR")
    expect(renderDigest(d, "nl")).toContain("Omzet: 25.00 EUR")
    expect(renderDigest(d, "nl")).toContain("s2 3 mislukte runs")
    expect(JSON.stringify(d)).not.toMatch(/email|name|address/)
  })
  it("small and mixed-currency amounts", () => {
    const d = buildWeeklyDigest(
      input({
        orders: [
          {
            id: "a",
            currency: "eur",
            total_minor: 5,
            created_at: new Date("2026-12-08T00:00:00Z"),
          },
          {
            id: "b",
            currency: "usd",
            total_minor: 100,
            created_at: new Date("2026-12-08T00:00:00Z"),
          },
        ],
      })
    )
    expect(renderDigest(d, "en")).toContain("Revenue: 0.05 EUR, 1.00 USD")
  })
})
