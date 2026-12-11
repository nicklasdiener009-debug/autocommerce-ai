import type { OrderLineInput } from "../../types"
import { costsFrom, readCosts, type CostData } from "../costs"
import { entry, fakeSource, history, input, INPUTS, LINK, OFFER } from "./fake"

const line = (over: Partial<OrderLineInput> = {}): OrderLineInput => ({
  order_id: "order_1",
  line_id: "line_1",
  product_id: "prod_1",
  variant_id: "variant_1",
  store_id: "sc_1",
  market: "nl",
  captured_at: "2026-10-01T10:00:00.000Z",
  quantity: 1,
  total: "2499",
  currency: "eur",
  vat_bp: "2100",
  ...over,
})

const data = (over: Partial<CostData> = {}): CostData => ({
  offers: [OFFER],
  links: [LINK],
  history: [history()],
  inputs: INPUTS,
  entries: {
    supplier_cost_minor: [],
    shipping_cost_minor: [],
    payment_fee_minor: [],
  },
  ...over,
})

const ESTIMATED = {
  costs: {
    unit_cost: "800",
    unit_cost_reason: null,
    unit_cost_label: "estimated",
    unit_shipping: "395",
    unit_shipping_label: "estimated",
    fee_bp: "150",
    fee_fixed: "25",
    fee_label: "estimated",
  },
  fee_share_entered: null,
}

describe("costsFrom", () => {
  it("uses the newest estimates before capture", () => {
    expect(costsFrom([line()], data()).get("line_1")).toEqual(ESTIMATED)
  })

  it("ignores rows from the capture time on (test 5)", () => {
    const later = "2026-10-01T10:00:00.000Z"
    const r = costsFrom(
      [line()],
      data({
        history: [
          history(),
          history({
            id: "scost_2",
            new_amount_minor: "999",
            created_at: later,
          }),
          history({
            id: "scost_3",
            new_amount_minor: "1",
            created_at: "2026-11-01T00:00:00Z",
          }),
        ],
        inputs: [
          ...INPUTS,
          input("shipping_cost_minor", "1", { entered_at: later }),
          input("payment_fee_bp", "999", {
            entered_at: "2026-12-01T00:00:00Z",
          }),
          input("payment_fee_fixed_minor", "999", { entered_at: later }),
        ],
      })
    )
    expect(r.get("line_1")).toEqual(ESTIMATED)
  })

  it("breaks equal times by the larger ID", () => {
    const r = costsFrom(
      [line()],
      data({
        history: [
          history({ id: "scost_b", new_amount_minor: "700" }),
          history({ id: "scost_a", new_amount_minor: "600" }),
          history({ id: "scost_x", created_at: "bad" }),
        ],
      })
    )
    expect(r.get("line_1")?.costs.unit_cost).toBe("700")
  })

  it("gives the reason for an unusable supplier cost", () => {
    const reason = (over: Partial<CostData>) =>
      costsFrom([line()], data(over)).get("line_1")?.costs
    expect(reason({ history: [] })).toMatchObject({
      unit_cost: null,
      unit_cost_reason: "supplier_cost_missing",
      unit_cost_label: "incomplete",
    })
    expect(
      reason({ history: [history({ new_currency: "USD" })] })?.unit_cost_reason
    ).toBe("cost_not_eur")
    expect(
      reason({ history: [history({ cost_includes_vat: true })] })
        ?.unit_cost_reason
    ).toBe("cost_includes_vat")
    expect(
      reason({ history: [history({ new_amount_minor: "-1" })] })
        ?.unit_cost_reason
    ).toBe("supplier_cost_missing")
    expect(reason({ offers: [] })?.unit_cost_reason).toBe(
      "supplier_cost_missing"
    )
    // Two suppliers for one variant: unknown which one shipped.
    expect(
      reason({
        offers: [OFFER, { ...OFFER, id: "soffer_2", supplier_id: "sup_2" }],
      })
    ).toMatchObject({
      unit_cost_reason: "supplier_cost_missing",
      unit_shipping: null,
    })
    expect(
      reason({ offers: [{ ...OFFER, variant_id: null }] })?.unit_cost_reason
    ).toBe("supplier_cost_missing")
  })

  it("misses shipping without a link or input, and the fee without both parts", () => {
    expect(
      costsFrom([line()], data({ links: [] })).get("line_1")?.costs
    ).toMatchObject({
      unit_shipping: null,
      unit_shipping_label: "incomplete",
    })
    expect(
      costsFrom([line()], data({ inputs: [INPUTS[0], INPUTS[1]] })).get(
        "line_1"
      )?.costs
    ).toMatchObject({ fee_bp: null, fee_fixed: null, fee_label: "incomplete" })
    // Another market's inputs never count.
    expect(
      costsFrom([line({ market: "de" })], data()).get("line_1")?.costs
    ).toMatchObject({
      unit_shipping: null,
      fee_bp: null,
    })
  })

  it("lets entered values for the line override estimates as actual", () => {
    const r = costsFrom(
      [line(), line({ line_id: "line_2" })],
      data({
        entries: {
          supplier_cost_minor: [
            entry({ id: "ment_1", kind: "supplier_cost_minor", value: "750" }),
            entry({
              id: "ment_2",
              kind: "supplier_cost_minor",
              value: "760",
              entered_at: new Date("2026-10-06T00:00:00Z"),
            }),
            entry({
              id: "ment_0",
              kind: "supplier_cost_minor",
              value: "1",
              store_id: "sc_2",
              entered_at: new Date("2026-10-09T00:00:00Z"),
            }),
            entry({
              id: "ment_9",
              kind: "supplier_cost_minor",
              value: "x",
              entered_at: new Date("2026-10-09T00:00:00Z"),
            }),
          ],
          shipping_cost_minor: [
            entry({
              id: "ment_3",
              kind: "shipping_cost_minor",
              value: "410",
              store_id: null,
            }),
            entry({
              id: "ment_4",
              kind: "shipping_cost_minor",
              value: "1",
              order_line_id: null,
            }),
            entry({
              id: "ment_5",
              kind: "shipping_cost_minor",
              value: "1",
              order_line_id: "line_other",
            }),
          ],
          payment_fee_minor: [
            entry({ id: "ment_6", kind: "payment_fee_minor", value: "61" }),
          ],
        },
      })
    )
    expect(r.get("line_1")).toEqual({
      costs: {
        unit_cost: "760",
        unit_cost_reason: null,
        unit_cost_label: "actual",
        unit_shipping: "410",
        unit_shipping_label: "actual",
        fee_bp: "0",
        fee_fixed: "61",
        fee_label: "actual",
      },
      fee_share_entered: "61",
    })
    expect(r.get("line_2")).toEqual(ESTIMATED)
  })

  it("orders equal entry times by ID", () => {
    const at = new Date("2026-10-05T00:00:00Z")
    const r = costsFrom(
      [line()],
      data({
        entries: {
          supplier_cost_minor: [
            entry({
              id: "ment_b",
              kind: "supplier_cost_minor",
              value: "2",
              entered_at: at,
            }),
            entry({
              id: "ment_a",
              kind: "supplier_cost_minor",
              value: "1",
              entered_at: at,
            }),
          ],
          shipping_cost_minor: [],
          payment_fee_minor: [],
        },
      })
    )
    expect(r.get("line_1")?.costs.unit_cost).toBe("2")
  })
})

describe("readCosts", () => {
  it("reads nothing for no lines", async () => {
    const { source } = fakeSource()
    const spy = jest.spyOn(source, "offers")
    expect(await readCosts(source, [], new Date())).toEqual(new Map())
    expect(spy).not.toHaveBeenCalled()
  })
  it("reads offers, links, history, inputs and entries as of the report time", async () => {
    const { source } = fakeSource({
      entries: [
        entry({
          kind: "supplier_cost_minor",
          value: "700",
          entered_at: new Date("2026-10-05T00:00:00Z"),
        }),
        entry({
          id: "ment_late",
          kind: "supplier_cost_minor",
          value: "1",
          entered_at: new Date("2026-12-01T00:00:00Z"),
        }),
      ],
    })
    const r = await readCosts(
      source,
      [line()],
      new Date("2026-11-01T00:00:00Z")
    )
    expect(r.get("line_1")?.costs).toMatchObject({
      unit_cost: "700",
      unit_cost_label: "actual",
      unit_shipping: "395",
      fee_bp: "150",
    })
  })
  it("skips the history read without an offer", async () => {
    const { source } = fakeSource({ offers: [] })
    const spy = jest.spyOn(source, "costHistory")
    await readCosts(source, [line()], new Date())
    expect(spy).not.toHaveBeenCalled()
  })
})
