import { MedusaError } from "@medusajs/framework/utils"
import { assertMinor, divRoundHalfUp, sumMinor } from "../ops/money"
import { orderLineContribution } from "../analytics/rules/order-line"
import type {
  OrderLineCosts,
  OrderLineInput,
  OrderLineResult,
  RefundState,
} from "../analytics/types"
import {
  COGS_COMPONENTS,
  evaluateCostModel,
  type CostComponentKey,
  type CostModel,
  type ValueLabel,
} from "./cost-model"
import { div, mulMinor, ratioBp, subMinor } from "./int"

/**
 * Profitability formulas (commerce-operations.md section 7.1, frozen v1).
 * Every formula and its rounding is documented in FORMULAS.md section 2.
 * Margin (share of net sales) and markup (share of cost) are different
 * numbers. Contribution is never called profit.
 */
export const PROFITABILITY_FORMULA_ID = "profitability-v1"

const BP = 10000

export type SalesLine = {
  /** Unit price including VAT, minor units. */
  unit_price_minor: number
  quantity: number
  /** Line discount including VAT, minor units, 0 or more. */
  discount_minor: number
  /** VAT rate of the line in basis points. */
  vat_bp: number
}

function assertLine(line: SalesLine): void {
  assertMinor(line.unit_price_minor, "unit_price_minor")
  assertMinor(line.discount_minor, "discount_minor")
  if (!Number.isSafeInteger(line.quantity) || line.quantity < 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_quantity")
  }
  if (!Number.isSafeInteger(line.vat_bp) || line.vat_bp < 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_vat_bp")
  }
  if (line.unit_price_minor < 0 || line.discount_minor < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_money: negative price or discount"
    )
  }
}

/** Gross amount of one line incl. VAT after discount: `unit * qty - discount`. */
export function lineGross(line: SalesLine): number {
  assertLine(line)
  const gross = mulMinor(line.unit_price_minor, line.quantity)
  if (line.discount_minor > gross) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_money: discount exceeds the line amount"
    )
  }
  return subMinor(gross, line.discount_minor)
}

/** 2.1 `grossSales = Σ (unit_price * quantity - discount)`, incl. VAT, before refunds. */
export function grossSales(lines: readonly SalesLine[]): number {
  return sumMinor(lines.map(lineGross))
}

/**
 * 2.2 `netSales = Σ round_half_up(line_gross * 10000 / (10000 + vat_bp)) - refunds_ex_vat`.
 * The per-line VAT removal is the `contribution-v1` net price formula.
 */
export function netSales(
  lines: readonly SalesLine[],
  refunds_ex_vat_minor: number
): number {
  assertMinor(refunds_ex_vat_minor, "refunds_ex_vat_minor")
  if (refunds_ex_vat_minor < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_money: refunds must not be negative"
    )
  }
  const net = lines.map((l) =>
    divRoundHalfUp(mulMinor(lineGross(l), BP), BP + l.vat_bp)
  )
  return subMinor(sumMinor(net), refunds_ex_vat_minor)
}

export type CogsUnit = { cost: CostModel; quantity: number }
export type LabelledAmount = {
  amount_minor: number | null
  label: ValueLabel
  reasons: string[]
}

/**
 * 2.3 `cogs = Σ quantity * (supplier_cost + supplier_shipping + fx_cost + packaging)`.
 * Missing supplier cost or shipping makes it `incomplete` (null), never 0.
 */
export function cogs(units: readonly CogsUnit[]): LabelledAmount {
  const reasons: string[] = []
  const amounts: number[] = []
  let estimated = false
  for (const u of units) {
    if (!Number.isSafeInteger(u.quantity) || u.quantity < 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_quantity")
    }
    const e = evaluateCostModel(u.cost, COGS_COMPONENTS)
    if (e.total_minor === null) {
      reasons.push(
        ...e.missing.map((k) => `${k}_missing:${u.cost.variant_id}`),
        ...e.currency_mismatch.map(
          (k) => `${k}_currency_mismatch:${u.cost.variant_id}`
        )
      )
      continue
    }
    if (e.label !== "actual") {
      estimated = true
    }
    amounts.push(mulMinor(e.total_minor, u.quantity))
  }
  if (reasons.length > 0) {
    return { amount_minor: null, label: "incomplete", reasons }
  }
  return {
    amount_minor: sumMinor(amounts),
    label: estimated ? "estimated" : "actual",
    reasons,
  }
}

/** 2.4 `grossProfit = netSales - cogs`. */
export function grossProfit(
  net_sales_minor: number,
  cogs_minor: number
): number {
  return subMinor(net_sales_minor, cogs_minor)
}

/** 2.5 `grossMarginBp = trunc(grossProfit * 10000 / netSales)`; null when netSales <= 0. */
export function grossMarginBp(
  gross_profit_minor: number,
  net_sales_minor: number
): number | null {
  assertMinor(gross_profit_minor)
  return net_sales_minor > 0
    ? ratioBp(gross_profit_minor, net_sales_minor, "trunc")
    : null
}

/**
 * NOTE (IR-W2-86 L5): the measurement report is order-contribution-v2 (customer-paid
 * shipping counted, 4.7.2); this module passes no `shipping_share`, so it stays v1:
 * an order with customer-paid shipping is `incomplete` here while the report counts
 * it. Passing the share needs the order's shipping methods, which the pricing
 * inputs do not carry; tracked as a follow-up.
 * 2.6 `contribution = Σ order-contribution-v1 line contributions` (PROMPT-008,
 * `src/lib/analytics/rules/order-line.ts`, reused unchanged): net price minus
 * supplier cost and shipping on the order date, the line's share of the
 * order's payment fee, and refunds without VAT. null when any line is null.
 * Not profit: overhead, salaries, tools and taxes on income are not in it.
 */
export function contribution(
  lines: readonly Pick<OrderLineResult, "contribution">[]
): number | null {
  const values: number[] = []
  for (const l of lines) {
    if (l.contribution === null) return null
    values.push(assertMinor(Number(l.contribution)))
  }
  return sumMinor(values)
}

/**
 * 2.6a `contributionAfterAllowances = contribution - allowances - advertising`,
 * where allowances are the cost-model extras order-contribution-v1 does not
 * deduct (fx_cost, packaging, return, refund and chargeback allowances,
 * other). A separately named figure, never called contribution.
 */
export function contributionAfterAllowances(
  contribution_minor: number,
  allowances_minor: number,
  advertising_minor: number
): number {
  return subMinor(
    contribution_minor,
    sumMinor([allowances_minor, advertising_minor])
  )
}

/** 2.7 `contributionMarginBp = trunc(contribution * 10000 / netSales)`; null when netSales <= 0. */
export function contributionMarginBp(
  contribution_minor: number,
  net_sales_minor: number
): number | null {
  assertMinor(contribution_minor)
  return net_sales_minor > 0
    ? ratioBp(contribution_minor, net_sales_minor, "trunc")
    : null
}

/**
 * 2.8 `markupBp = trunc((net_price - cogs) * 10000 / cogs)`; null when cogs <= 0.
 * Markup is relative to cost; margin is relative to the price.
 */
export function markupBp(
  net_price_minor: number,
  cogs_minor: number
): number | null {
  assertMinor(net_price_minor)
  return cogs_minor > 0
    ? ratioBp(subMinor(net_price_minor, cogs_minor), cogs_minor, "trunc")
    : null
}

/** 2.9 `cac = round_half_up(advertising_spend / new_customers)`; null when no new customers. */
export function cac(
  advertising_spend_minor: number,
  new_customers: number
): number | null {
  assertMinor(advertising_spend_minor)
  assertMinor(new_customers, "new_customers")
  return new_customers > 0
    ? divRoundHalfUp(advertising_spend_minor, new_customers)
    : null
}

/** 2.10 `roasBp = trunc(attributed_net_sales * 10000 / advertising_spend)`; null when spend is 0. */
export function roasBp(
  attributed_net_sales_minor: number,
  advertising_spend_minor: number
): number | null {
  assertMinor(attributed_net_sales_minor)
  return advertising_spend_minor > 0
    ? ratioBp(attributed_net_sales_minor, advertising_spend_minor, "trunc")
    : null
}

/**
 * 2.11 `breakEvenCac = floor(contribution_before_advertising / new_customers)`;
 * null when no new customers. Floor, so spending exactly this never loses.
 */
export function breakEvenCac(
  contribution_before_advertising_minor: number,
  new_customers: number
): number | null {
  assertMinor(contribution_before_advertising_minor)
  assertMinor(new_customers, "new_customers")
  return new_customers > 0
    ? div(contribution_before_advertising_minor, new_customers, "floor")
    : null
}

/**
 * 2.12 `breakEvenRoasBp = ceil(net_sales * 10000 / contribution_before_advertising)`;
 * null when the contribution before advertising is 0 or less (no ROAS breaks even).
 */
export function breakEvenRoasBp(
  net_sales_minor: number,
  contribution_before_advertising_minor: number
): number | null {
  assertMinor(net_sales_minor)
  return contribution_before_advertising_minor > 0
    ? ratioBp(net_sales_minor, contribution_before_advertising_minor, "ceil")
    : null
}

/** One order line of the product, with the inputs order-contribution-v1 needs. */
export type ProductOrderLine = {
  line: OrderLineInput
  /** Order-date costs as PROMPT-008 reads them (append-only history). */
  costs: OrderLineCosts
  /** The line's share of the order's payment fee (`splitOrderFee` over the whole order). */
  fee_share: string | null
  refunds: RefundState
  settled: boolean
  customer_paid_shipping?: boolean
  /** cost-v1 model of the line's variant, for the extras order-contribution-v1 does not deduct. */
  extras: CostModel
}

export type ProductProfitabilityInput = {
  product_id: string
  /** order-contribution-v1 is EUR-only; any other currency is refused. */
  currency: string
  lines: ProductOrderLine[]
  /** Advertising spend allocated to the product; null = not known. */
  advertising_minor: number | null
  new_customers: number | null
}

/** Contract 2.5 labels used here; `pending` = an order not yet settled (PROMPT-008 `delayed`). */
export type ProfitLabel = ValueLabel | "pending"

export type ProductProfitability = {
  formula: typeof PROFITABILITY_FORMULA_ID
  contribution_formula: "order-contribution-v1"
  product_id: string
  currency: string
  /** null only when an amount is beyond the safe-integer range. */
  gross_sales_minor: number | null
  net_sales_minor: number | null
  cogs_minor: number | null
  gross_profit_minor: number | null
  gross_margin_bp: number | null
  markup_bp: number | null
  /** Σ order-contribution-v1 line contributions. */
  contribution_minor: number | null
  contribution_margin_bp: number | null
  /** fx_cost, packaging, return, refund and chargeback allowances, other (present ones). */
  allowances_minor: number | null
  advertising_minor: number | null
  /** contribution - allowances - advertising (2.6a); not the contribution. */
  contribution_after_allowances_minor: number | null
  contribution_after_allowances_margin_bp: number | null
  roas_bp: number | null
  cac_minor: number | null
  break_even_cac_minor: number | null
  break_even_roas_bp: number | null
  label: ProfitLabel
  reasons: string[]
  not_included: string[]
  /** Per-line order-contribution-v1 results, unchanged. */
  lines: OrderLineResult[]
}

/** Extras not in order-contribution-v1; fx_cost and packaging are also part of cogs (2.3). */
const EXTRAS: readonly CostComponentKey[] = [
  "fx_cost",
  "packaging",
  "return_allowance",
  "refund_allowance",
  "chargeback_allowance",
  "other",
]

const LABEL_ORDER: readonly ProfitLabel[] = [
  "actual",
  "estimated",
  "pending",
  "incomplete",
]
const worst = (labels: readonly ProfitLabel[]): ProfitLabel =>
  labels.reduce<ProfitLabel>(
    (a, b) => (LABEL_ORDER.indexOf(b) > LABEL_ORDER.indexOf(a) ? b : a),
    "actual"
  )

const toMinor = (value: string | null): number | null =>
  value === null ? null : assertMinor(Number(value))

/**
 * 2.13 All metrics for one product. Contribution is order-contribution-v1
 * (2.6) computed here through `orderLineContribution` itself, so cost on the
 * order date, the per-order fee split, refunds and customer-paid shipping
 * follow PROMPT-008 exactly. Extras are reported apart (2.6a).
 */
export function productProfitability(
  input: ProductProfitabilityInput
): ProductProfitability {
  try {
    return computeProduct(input)
  } catch (error) {
    // An amount beyond the safe-integer range (2^53) never throws out of a
    // report: the product is incomplete, like a malformed order line.
    if (
      !(error instanceof Error) ||
      !error.message.startsWith("invalid_money")
    ) {
      throw error
    }
    const lines = input.lines.map(lineResult)
    return {
      formula: PROFITABILITY_FORMULA_ID,
      contribution_formula: "order-contribution-v1",
      product_id: input.product_id,
      currency: input.currency,
      gross_sales_minor: null,
      net_sales_minor: null,
      cogs_minor: null,
      gross_profit_minor: null,
      gross_margin_bp: null,
      markup_bp: null,
      contribution_minor: null,
      contribution_margin_bp: null,
      allowances_minor: null,
      advertising_minor: input.advertising_minor,
      contribution_after_allowances_minor: null,
      contribution_after_allowances_margin_bp: null,
      roas_bp: null,
      cac_minor: null,
      break_even_cac_minor: null,
      break_even_roas_bp: null,
      label: "incomplete",
      reasons: ["amount_out_of_range"],
      not_included: [],
      lines,
    }
  }
}

function lineResult(l: ProductOrderLine): OrderLineResult {
  return orderLineContribution(l.line, l.costs, l.fee_share, l.refunds, {
    settled: l.settled,
    customer_paid_shipping: l.customer_paid_shipping,
  })
}

function computeProduct(
  input: ProductProfitabilityInput
): ProductProfitability {
  const reasons: string[] = []
  const notIncluded = new Set<string>()
  const labels: ProfitLabel[] = []
  if (input.currency !== "eur") reasons.push("currency_not_eur")

  const results = input.lines.map(lineResult)

  const net: number[] = []
  const cogsParts: number[] = []
  const allowances: number[] = []
  let netKnown = true
  let cogsKnown = true
  input.lines.forEach((l, i) => {
    const r = results[i]
    reasons.push(...r.reasons)
    labels.push(r.label === "delayed" ? "pending" : r.label)
    if (l.line.product_id !== input.product_id) {
      reasons.push(`line_other_product:${l.line.line_id}`)
    }
    if (
      l.extras.variant_id !== l.line.variant_id ||
      l.extras.currency !== input.currency
    ) {
      reasons.push(`cost_model_mismatch:${l.line.line_id}`)
    }
    const total = toMinor(r.revenue)
    const vat = r.reasons.includes("invalid_line")
      ? null
      : toMinor(l.line.vat_bp)
    const refund = toMinor(r.refunds)
    if (total === null || vat === null || refund === null) {
      netKnown = false
    } else {
      net.push(subMinor(divRoundHalfUp(mulMinor(total, BP), BP + vat), refund))
    }
    const unitCost =
      l.costs.unit_cost_reason === null ? toMinor(l.costs.unit_cost) : null
    const unitShip = toMinor(l.costs.unit_shipping)
    if (
      unitCost === null ||
      unitShip === null ||
      r.reasons.includes("invalid_line")
    ) {
      cogsKnown = false
    } else {
      cogsParts.push(mulMinor(sumMinor([unitCost, unitShip]), l.line.quantity))
    }
    for (const key of EXTRAS) {
      const c = l.extras.components[key]
      if (c.amount_minor === null || c.class === "missing") {
        notIncluded.add(key)
        continue
      }
      if (c.currency !== l.extras.currency) {
        reasons.push(`${key}_currency_mismatch:${l.line.line_id}`)
        continue
      }
      if (c.class !== "known") labels.push("estimated")
      const amount = mulMinor(c.amount_minor, Math.max(0, l.line.quantity))
      allowances.push(amount)
      if (key === "fx_cost" || key === "packaging") cogsParts.push(amount)
    }
  })

  const gross = sumMinor(results.map((r) => toMinor(r.revenue) as number))
  const netSalesMinor = netKnown ? sumMinor(net) : null
  const cogsMinor = cogsKnown ? sumMinor(cogsParts) : null
  const contrib = contribution(results)
  const allowancesMinor = sumMinor(allowances)
  if (input.advertising_minor === null) reasons.push("advertising_unknown")
  const sorted = [...new Set(reasons)]
  const complete = sorted.length === 0

  const gp =
    complete && netSalesMinor !== null && cogsMinor !== null
      ? grossProfit(netSalesMinor, cogsMinor)
      : null
  const beforeAds =
    complete && contrib !== null ? subMinor(contrib, allowancesMinor) : null
  const after =
    beforeAds !== null
      ? contributionAfterAllowances(
          contrib as number,
          allowancesMinor,
          input.advertising_minor as number
        )
      : null
  const ads = input.advertising_minor
  const customers = input.new_customers
  if (notIncluded.size > 0) labels.push("estimated")
  const ratio = (x: number | null) =>
    x !== null && netSalesMinor !== null
      ? contributionMarginBp(x, netSalesMinor)
      : null

  return {
    formula: PROFITABILITY_FORMULA_ID,
    contribution_formula: "order-contribution-v1",
    product_id: input.product_id,
    currency: input.currency,
    gross_sales_minor: gross,
    net_sales_minor: netSalesMinor,
    cogs_minor: cogsMinor,
    gross_profit_minor: gp,
    gross_margin_bp:
      gp !== null && netSalesMinor !== null
        ? grossMarginBp(gp, netSalesMinor)
        : null,
    markup_bp:
      complete && netSalesMinor !== null && cogsMinor !== null
        ? markupBp(netSalesMinor, cogsMinor)
        : null,
    contribution_minor: complete ? contrib : null,
    contribution_margin_bp: complete ? ratio(contrib) : null,
    allowances_minor: allowancesMinor,
    advertising_minor: ads,
    contribution_after_allowances_minor: after,
    contribution_after_allowances_margin_bp: ratio(after),
    roas_bp:
      complete && ads !== null && netSalesMinor !== null
        ? roasBp(netSalesMinor, ads)
        : null,
    cac_minor: ads !== null && customers !== null ? cac(ads, customers) : null,
    break_even_cac_minor:
      beforeAds !== null && customers !== null
        ? breakEvenCac(beforeAds, customers)
        : null,
    break_even_roas_bp:
      beforeAds !== null && netSalesMinor !== null
        ? breakEvenRoasBp(netSalesMinor, beforeAds)
        : null,
    label: complete ? worst(labels) : "incomplete",
    reasons: sorted,
    not_included: [...notIncluded].sort(),
    lines: results,
  }
}

export type StoreProfitability = {
  formula: typeof PROFITABILITY_FORMULA_ID
  store_id: string
  currency: string
  products_total: number
  products_complete: number
  /** Totals over all products; null unless every product is complete. */
  net_sales_minor: number | null
  contribution_minor: number | null
  contribution_margin_bp: number | null
  contribution_after_allowances_minor: number | null
  /** Sums over the complete products only, shown separately (never as the total). */
  complete_only: {
    net_sales_minor: number
    contribution_minor: number
    contribution_after_allowances_minor: number
  }
  label: ProfitLabel
  reasons: string[]
}

/**
 * 2.14 Store totals: sums of the products. One incomplete product makes the
 * store total `incomplete`; the sum of the complete ones is reported apart.
 * Products in another currency are refused (convert to a reporting currency first).
 */
export function storeProfitability(
  store_id: string,
  currency: string,
  products: readonly ProductProfitability[]
): StoreProfitability {
  const reasons: string[] = []
  const complete = products.filter((p) => {
    if (p.currency !== currency) {
      reasons.push(`currency_mismatch:${p.product_id}`)
      return false
    }
    if (p.label === "incomplete") {
      reasons.push(`incomplete:${p.product_id}`)
      return false
    }
    return true
  })
  const net = sumMinor(complete.map((p) => p.net_sales_minor as number))
  const contrib = sumMinor(complete.map((p) => p.contribution_minor as number))
  const after = sumMinor(
    complete.map((p) => p.contribution_after_allowances_minor as number)
  )
  const all = reasons.length === 0
  return {
    formula: PROFITABILITY_FORMULA_ID,
    store_id,
    currency,
    products_total: products.length,
    products_complete: complete.length,
    net_sales_minor: all ? net : null,
    contribution_minor: all ? contrib : null,
    contribution_margin_bp: all ? contributionMarginBp(contrib, net) : null,
    contribution_after_allowances_minor: all ? after : null,
    complete_only: {
      net_sales_minor: net,
      contribution_minor: contrib,
      contribution_after_allowances_minor: after,
    },
    label: all ? worst(complete.map((p) => p.label)) : "incomplete",
    reasons,
  }
}
