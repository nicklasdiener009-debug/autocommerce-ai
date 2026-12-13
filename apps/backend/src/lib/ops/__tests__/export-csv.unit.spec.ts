import {
  EXCEPTION_COLUMNS,
  ORDER_COLUMNS,
  exceptionsCsv,
  inRange,
  ordersCsv,
  refundsCsv,
  toMinor,
} from "../export-csv"

describe("owner CSV exports", () => {
  it("orders: header, minor units, e-mail and name only, injection safe", () => {
    const out = ordersCsv([
      {
        id: "order_1",
        display_id: 7,
        created_at: "2026-12-01T10:00:00Z",
        status: "pending",
        currency_code: "eur",
        total: 12.95,
        email: "=cmd@example.test",
        shipping_address: {
          first_name: "Testa",
          last_name: "Klant, jr",
          country_code: "nl",
        },
      },
    ])
    const [head, row] = out.split("\r\n")
    expect(head).toBe(ORDER_COLUMNS.join(","))
    expect(row).toBe(
      `order_1,7,2026-12-01T10:00:00.000Z,pending,eur,1295,nl,'=cmd@example.test,"Testa Klant, jr"`
    )
    expect(out.endsWith("\r\n")).toBe(true)
    expect(head).not.toMatch(/address_1|phone|postal/)
  })

  it("toMinor is exact for two decimals", () => {
    expect(toMinor(0.29)).toBe(29)
    expect(toMinor(19.99)).toBe(1999)
    expect(toMinor(null)).toBe(0)
  })

  it("refunds: amounts stay numbers, nulls are empty", () => {
    const out = refundsCsv([
      {
        id: "rfd_1",
        order_id: "order_1",
        return_request_id: null,
        created_at: new Date("2026-12-02T00:00:00Z"),
        status: "succeeded",
        reason_code: "damaged",
        currency: "eur",
        amount_minor: 1000,
        provider_refund_id: "re_1",
        outcome_code: null,
      },
    ])
    expect(out.split("\r\n")[1]).toBe(
      "rfd_1,order_1,,2026-12-02T00:00:00.000Z,succeeded,damaged,eur,1000,re_1,"
    )
  })

  it("exceptions: no evidence or free-text columns", () => {
    expect(EXCEPTION_COLUMNS).not.toContain("evidence")
    expect(EXCEPTION_COLUMNS).not.toContain("recommended_action")
    const out = exceptionsCsv([
      {
        id: "exc_1",
        kind: "refund_failed",
        severity: "high",
        status: "open",
        order_id: null,
        reason_code: "stripe_refused",
        responsible_role: "operator",
        attempts: 1,
        created_at: "2026-12-03T00:00:00Z",
        resolved_at: null,
      },
    ])
    expect(out.split("\r\n")[1]).toBe(
      "exc_1,refund_failed,high,open,,stripe_refused,operator,1,2026-12-03T00:00:00.000Z,"
    )
  })

  it("inRange keeps rows inside the bounds; rows without a time never match a bound", () => {
    const rows = [
      { t: "2026-12-01T00:00:00Z" },
      { t: "2026-12-05T00:00:00Z" },
      { t: null },
    ]
    const at = (r: { t: string | null }) => r.t
    expect(inRange(rows, at, "2026-12-02T00:00:00Z")).toHaveLength(1)
    expect(inRange(rows, at, undefined, "2026-12-02T00:00:00Z")).toHaveLength(1)
    expect(inRange(rows, at)).toHaveLength(2)
  })
})
