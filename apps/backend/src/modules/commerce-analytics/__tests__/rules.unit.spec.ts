import {
  checkEntry,
  checkReport,
  findIdentifier,
  isIdentifierValue,
  requireDay,
  requireTime,
} from "../rules"

const entry = (over: Record<string, unknown> = {}) =>
  ({
    kind: "supplier_cost_minor",
    store_id: "store_1",
    order_id: "order_1",
    order_line_id: "line_1",
    value: "1250",
    source_note_code: "invoice",
    entered_by: "user_1",
    ...over,
  }) as never

const report = (over: Record<string, unknown> = {}) =>
  ({
    store_id: "store_1",
    market: "nl",
    period_from: "2026-11-01",
    period_to: "2026-11-30T23:59:59.999Z",
    rule_version: "measurement-v1",
    body: { products: [{ product_id: "prod_1", units: 3 }] },
    ...over,
  }) as never

const failure = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

describe("commerce_analytics rules", () => {
  describe("checkEntry", () => {
    it("accepts a valid amount entry", () => {
      expect(checkEntry(entry())).toEqual({
        kind: "supplier_cost_minor",
        store_id: "store_1",
        order_id: "order_1",
        order_line_id: "line_1",
        value: "1250",
        source_note_code: "invoice",
        entered_by: "user_1",
      })
    })

    it("accepts zero and 12 digits, and missing optional IDs as null", () => {
      expect(
        checkEntry(entry({ value: "0", store_id: undefined, order_id: null }))
      ).toMatchObject({ value: "0", store_id: null, order_id: null })
      expect(checkEntry(entry({ value: "999999999999" })).value).toBe(
        "999999999999"
      )
    })

    it("accepts a refunds_checked_until date for a store", () => {
      expect(
        checkEntry(
          entry({
            kind: "refunds_checked_until",
            value: "2024-02-29",
            order_id: null,
            order_line_id: null,
            source_note_code: "stripe_dashboard",
          })
        )
      ).toMatchObject({ kind: "refunds_checked_until", value: "2024-02-29" })
    })

    it.each([
      ["invalid kind", { kind: "profit" }],
      ["missing kind", { kind: undefined }],
      ["negative value", { value: "-1" }],
      ["non-integer value", { value: "1.5" }],
      ["leading zero", { value: "01" }],
      ["13 digits", { value: "1000000000000" }],
      ["number instead of string", { value: 5 }],
      ["date as an amount", { value: "2026-12-01" }],
      ["unknown note code", { source_note_code: "phone_call" }],
      ["empty entered_by", { entered_by: "" }],
      ["free text entered_by", { entered_by: "Jane Doe" }],
      ["bad store_id", { store_id: "a b" }],
      ["bad order_line_id", { order_line_id: "" }],
      ["refund without a line", { kind: "refund_minor", order_line_id: null }],
    ])("refuses %s with invalid_data", (_name, over) => {
      expect(failure(() => checkEntry(entry(over)))).toMatchObject({
        code: "invalid_data",
        status: 400,
      })
    })

    it.each([
      ["bad date", { value: "2026-02-30" }],
      ["no leap day", { value: "2026-02-29" }],
      ["not a date", { value: "1250" }],
      ["date-time", { value: "2026-12-01T00:00:00Z" }],
      ["no store", { store_id: null }],
      ["with a line", { order_line_id: "line_1" }],
      ["with an order", { order_id: "order_1" }],
    ])("refuses refunds_checked_until with %s", (_name, over) => {
      const base = {
        kind: "refunds_checked_until",
        value: "2026-12-01",
        order_id: null,
        order_line_id: null,
      }
      expect(
        failure(() => checkEntry(entry({ ...base, ...over })))
      ).toMatchObject({ code: "invalid_data", status: 400 })
    })

    it("refuses a missing input", () => {
      expect(failure(() => checkEntry(null as never))).toMatchObject({
        code: "invalid_data",
      })
    })
  })

  describe("dates", () => {
    it("checks real calendar days", () => {
      expect(requireDay("2026-12-31", "d")).toBe("2026-12-31")
      for (const bad of [
        "2026-13-01",
        "2026-00-10",
        "2025-02-29",
        "2026-02-29",
        "2026-04-31",
        "26-1-1",
        7,
      ])
        expect(failure(() => requireDay(bad, "d"))).toMatchObject({
          code: "invalid_data",
        })
    })

    it("reads ISO times and Dates", () => {
      expect(requireTime("2026-12-01", "t").toISOString()).toBe(
        "2026-12-01T00:00:00.000Z"
      )
      expect(requireTime("2026-12-01T10:00:00+01:00", "t").toISOString()).toBe(
        "2026-12-01T09:00:00.000Z"
      )
      const d = new Date("2026-12-01T00:00:00Z")
      expect(requireTime(d, "t").getTime()).toBe(d.getTime())
      expect(requireTime("2024-02-29T23:59:59.999Z", "t").toISOString()).toBe(
        "2024-02-29T23:59:59.999Z"
      )
      for (const bad of [
        "yesterday",
        "2026-02-30",
        "2026-02-29",
        "2026-02-30T10:00Z",
        "2026-02-29T10:00:00Z",
        "2026-12-01T24:00Z",
        "2026-12-01T23:60Z",
        "2026-12-01T23:59:60Z",
        "2026-12-01T25:00:00Z",
        "2026-12-01T10:00+24:00",
        "2026-12-01T10:00+01:60",
        new Date(NaN),
        123,
      ])
        expect(failure(() => requireTime(bad, "t"))).toMatchObject({
          code: "invalid_data",
        })
    })
  })

  describe("findIdentifier", () => {
    it.each([
      [{ order_id: "o" }, "orderid"],
      [{ orderId: "o" }, "orderid"],
      [{ "order-id": "o" }, "orderid"],
      [{ "customer_id ": "c" }, "customerid"],
      [{ OrderLineId: 1 }, "orderlineid"],
      [{ a: { b: { cart_id: 1 } } }, "cartid"],
      [{ rows: [{ x: 1 }, { CustomerID: null }] }, "customerid"],
      [[[{ "E-Mail": 2 }]], "email"],
      [{ lines: [[{ x: [{ "line.id": "l" }] }]] }, "lineid"],
    ])("finds the key in %j", (body, key) => {
      expect(findIdentifier(body)).toEqual({ kind: "key", key })
    })

    it.each([
      [{ note: "ord_01JABC" }],
      [{ a: ["order_01HZY8K2"] }],
      [{ a: { b: [{ c: "see cart_01J0000ABCD" }] } }],
      [{ who: "cus_01JXYZ12" }],
      [{ line: "ordli_01JQWE99" }],
      [{ line: "ordli01JQWE99" }],
      [{ contact: "a@b" }],
      [["x", ["@"]]],
      ["ord_01JABC"],
    ])("finds an identifier value in %j", (body) => {
      expect(findIdentifier(body)).toEqual({ kind: "value" })
    })

    it("allows other keys and values that only mention identifiers", () => {
      expect(
        findIdentifier({
          product_id: "prod_01JABC",
          variant: "variant_01JABC",
          order_count: 3,
          note: "order_id",
          words: [
            "order_line",
            "ordering",
            "cart_total",
            "customer_paid_shipping",
          ],
          formula: "order-contribution-v1",
          list: ["email", { line_ids_count: 2 }, "record_01JABC"],
          nothing: null,
          flag: true,
        })
      ).toBeNull()
      expect(findIdentifier("order_id")).toBeNull()
    })

    it("checks single values", () => {
      expect(isIdentifierValue("x ord_01AB y")).toBe(true)
      expect(isIdentifierValue("xord_01AB")).toBe(false)
      expect(isIdentifierValue("refunds_not_checked")).toBe(false)
    })
  })

  describe("checkReport", () => {
    it("returns the report as it will be stored", () => {
      const v = checkReport(report())
      expect(v).toMatchObject({
        store_id: "store_1",
        market: "nl",
        rule_version: "measurement-v1",
        body: { products: [{ product_id: "prod_1", units: 3 }] },
      })
      expect(v.period_from.toISOString()).toBe("2026-11-01T00:00:00.000Z")
    })

    it("refuses an identifier key at any depth", () => {
      expect(
        failure(() =>
          checkReport(report({ body: { a: [{ b: { email: "x" } }] } }))
        )
      ).toMatchObject({ code: "report_contains_identifier", status: 400 })
      for (const body of [
        { "Order-Id": 1 },
        { a: ["x", { note: "ord_01JABC" }] },
        { contact: "someone@example.test" },
      ]) {
        const e = failure(() => checkReport(report({ body }))) as unknown as {
          code: string
          message: string
        }
        expect(e).toMatchObject({
          code: "report_contains_identifier",
          status: 400,
        })
        expect(e.message).not.toContain("01JABC")
        expect(e.message).not.toContain("example")
      }
    })

    it.each([
      ["bad store", { store_id: "" }],
      ["bad market", { market: "fr" }],
      ["bad period", { period_from: "soon" }],
      ["impossible period day", { period_to: "2026-02-30T10:00Z" }],
      ["period at 24:00", { period_to: "2026-11-30T24:00Z" }],
      [
        "reversed period",
        { period_from: "2026-12-01", period_to: "2026-11-01" },
      ],
      ["bad rule version", { rule_version: "v 1" }],
      ["array body", { body: [] }],
      ["null body", { body: null }],
      [
        "cyclic body",
        {
          body: (() => {
            const o: any = {}
            o.o = o
            return o
          })(),
        },
      ],
      ["huge body", { body: { s: "x".repeat(1024 * 1024) } }],
    ])("refuses %s with invalid_data", (_name, over) => {
      expect(failure(() => checkReport(report(over)))).toMatchObject({
        code: "invalid_data",
        status: 400,
      })
    })

    it("refuses a missing input", () => {
      expect(failure(() => checkReport(undefined as never))).toMatchObject({
        code: "invalid_data",
      })
    })
  })
})
