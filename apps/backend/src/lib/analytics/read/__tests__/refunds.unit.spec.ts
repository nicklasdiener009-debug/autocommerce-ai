import type { OrderLineInput } from "../../types"
import { readRefunds, refundStatesFrom } from "../refunds"
import { entry, fakeSource } from "./fake"

const line = (line_id: string, captured_at: string): OrderLineInput => ({
  order_id: "order_1",
  line_id,
  product_id: "prod_1",
  variant_id: "variant_1",
  store_id: "sc_1",
  market: "nl",
  captured_at,
  quantity: 1,
  total: "2499",
  currency: "eur",
  vat_bp: "2100",
})
const NOW = new Date("2026-12-01T00:00:00Z")
// 22:30 UTC on 30 Sep is 1 Oct in Amsterdam.
const lines = [
  line("line_1", "2026-09-30T22:30:00Z"),
  line("line_2", "2026-10-15T10:00:00Z"),
]

describe("refundStatesFrom (test 7)", () => {
  it("is unknown until refunds are checked", () => {
    const r = refundStatesFrom(lines, null, [entry({ value: "500" })], NOW)
    expect([...r.values()]).toEqual([
      { status: "unknown" },
      { status: "unknown" },
    ])
  })
  it("is 0 up to the checked date (Amsterdam day) and unknown after it", () => {
    const r = refundStatesFrom(lines, "2026-10-01", [], NOW)
    expect(r.get("line_1")).toEqual({ status: "checked", amount_excl_vat: "0" })
    expect(r.get("line_2")).toEqual({ status: "unknown" })
    expect(
      refundStatesFrom(lines, "2026-09-30", [], NOW).get("line_1")
    ).toEqual({ status: "unknown" })
  })
  it("subtracts a late refund in the order's month; the newest entry counts", () => {
    const r = refundStatesFrom(
      lines,
      "2026-11-30",
      [
        entry({
          id: "ment_1",
          value: "500",
          entered_at: new Date("2026-11-20T00:00:00Z"),
        }),
        entry({
          id: "ment_2",
          value: "300",
          entered_at: new Date("2026-11-25T00:00:00Z"),
        }),
        entry({
          id: "ment_3",
          value: "1",
          entered_at: new Date("2026-12-02T00:00:00Z"),
        }),
        entry({
          id: "ment_4",
          value: "2",
          store_id: "sc_2",
          entered_at: new Date("2026-11-26T00:00:00Z"),
        }),
        entry({
          id: "ment_5",
          value: "bad",
          entered_at: new Date("2026-11-27T00:00:00Z"),
        }),
        entry({ id: "ment_6", value: "3", order_line_id: null }),
        entry({
          id: "ment_7",
          value: "4",
          order_line_id: "line_2",
          store_id: null,
        }),
      ],
      NOW
    )
    expect(r.get("line_1")).toEqual({
      status: "checked",
      amount_excl_vat: "300",
    })
    expect(r.get("line_2")).toEqual({ status: "checked", amount_excl_vat: "4" })
  })
  it("orders equal entry times by ID", () => {
    const at = new Date("2026-11-20T00:00:00Z")
    const r = refundStatesFrom(
      lines,
      "2026-11-30",
      [
        entry({ id: "ment_b", value: "2", entered_at: at }),
        entry({ id: "ment_a", value: "1", entered_at: at }),
      ],
      NOW
    )
    expect(r.get("line_1")).toEqual({ status: "checked", amount_excl_vat: "2" })
  })
})

describe("readRefunds", () => {
  it("reads the store's checked date and the lines' entries", async () => {
    const { source } = fakeSource({
      checked: { sc_1: "2026-10-31" },
      entries: [entry({ value: "120" })],
    })
    const r = await readRefunds(source, "sc_1", lines, NOW)
    expect(r.get("line_1")).toEqual({
      status: "checked",
      amount_excl_vat: "120",
    })
  })
  it("reads nothing for no lines", async () => {
    const { source } = fakeSource()
    const spy = jest.spyOn(source, "refundsCheckedUntil")
    expect(await readRefunds(source, "sc_1", [], NOW)).toEqual(new Map())
    expect(spy).not.toHaveBeenCalled()
  })
})
