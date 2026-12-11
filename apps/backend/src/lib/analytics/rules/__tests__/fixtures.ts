import type { OrderLineCosts, OrderLineInput } from "../../types"

export const line = (over: Partial<OrderLineInput> = {}): OrderLineInput => ({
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

export const costs = (over: Partial<OrderLineCosts> = {}): OrderLineCosts => ({
  unit_cost: "800",
  unit_cost_reason: null,
  unit_cost_label: "estimated",
  unit_shipping: "395",
  unit_shipping_label: "estimated",
  fee_bp: "150",
  fee_fixed: "25",
  fee_label: "estimated",
  ...over,
})

export const NO_REFUND = { status: "checked", amount_excl_vat: "0" } as const

/** Options for a line of a settled order. */
export const DONE = { settled: true } as const
