import {
  promotionCodes,
  promotionHoldKey,
  promotionsInFlight,
} from "../promotion-hold"

describe("promotion-hold (B158-05)", () => {
  it("lock key is per code", () => {
    expect(promotionHoldKey("TENOFF")).toBe("ac-promo-hold:TENOFF")
  })

  it("codes are distinct, sorted and skip empty or missing codes", () => {
    expect(
      promotionCodes([
        { code: "B" },
        { code: "A" },
        { code: "B" },
        { code: null },
        { code: "" },
        {},
        null as never,
      ])
    ).toEqual(["A", "B"])
  })

  it("no codes: no query, empty map", async () => {
    const pg = { raw: jest.fn() }
    expect(await promotionsInFlight(pg, [], "cart_1", 100)).toEqual(new Map())
    expect(pg.raw).not.toHaveBeenCalled()
  })

  it("counts per code, excludes this cart, binds codes twice then cart and now", async () => {
    const pg = {
      raw: jest.fn(async () => ({
        rows: [
          { code: "A", n: "2" },
          { code: "B", n: 1 },
        ],
      })),
    }
    const out = await promotionsInFlight(pg, ["A", "B"], "cart_1", 1700)
    expect(out).toEqual(
      new Map([
        ["A", 2],
        ["B", 1],
      ])
    )
    const [sql, bindings] = pg.raw.mock.calls[0] as unknown as [
      string,
      unknown[],
    ]
    expect(bindings).toEqual(["A", "B", "A", "B", "cart_1", 1700])
    expect(sql.match(/IN \(\?, \?\)/g)).toHaveLength(2)
    expect(sql).toContain("c.id <> ?")
    expect(sql).toContain("c.completed_at IS NULL")
    expect(sql).toContain("::bigint > ?")
  })

  it("a driver answer without rows counts nothing", async () => {
    const pg = { raw: jest.fn(async () => ({})) }
    expect(await promotionsInFlight(pg, ["A"], "cart_1", 1)).toEqual(new Map())
  })
})
