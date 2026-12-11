import { MedusaError } from "@medusajs/framework/utils"
import { assertMinor, divRoundHalfUp, sumMinor } from "../ops/money"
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
  return subMinor(
    mulMinor(line.unit_price_minor, line.quantity),
    line.discount_minor
  )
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

export type VariableCosts = {
  payment_fees_minor: number
  return_allowance_minor: number
  refund_allowance_minor: number
  chargeback_allowance_minor: number
  advertising_minor: number
  other_minor: number
}

/**
 * 2.6 `contribution = grossProfit - payment_fees - return_allowance -
 * refund_allowance - chargeback_allowance - advertising - other`.
 * Not profit: overhead, salaries, tools and taxes on income are not in it.
 */
export function contribution(
  gross_profit_minor: number,
  costs: VariableCosts
): number {
  return subMinor(
    gross_profit_minor,
    sumMinor([
      costs.payment_fees_minor,
      costs.return_allowance_minor,
      costs.refund_allowance_minor,
      costs.chargeback_allowance_minor,
      costs.advertising_minor,
      costs.other_minor,
    ])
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

export type ProductSalesLine = SalesLine & { cost: CostModel }

export type ProductProfitabilityInput = {
  product_id: string
  currency: string
  lines: ProductSalesLine[]
  /** null = refunds not checked: the result is incomplete. */
  refunds_ex_vat_minor: number | null
  /** Payment fees actually charged; null = not known. */
  payment_fees_minor: number | null
  /** Advertising spend allocated to the product; null = not known. */
  advertising_minor: number | null
  new_customers: number | null
}

export type ProductProfitability = {
  formula: typeof PROFITABILITY_FORMULA_ID
  product_id: string
  currency: string
  gross_sales_minor: number
  net_sales_minor: number | null
  cogs_minor: number | null
  gross_profit_minor: number | null
  gross_margin_bp: number | null
  contribution_minor: number | null
  contribution_margin_bp: number | null
  markup_bp: number | null
  advertising_minor: number | null
  roas_bp: number | null
  cac_minor: number | null
  break_even_cac_minor: number | null
  break_even_roas_bp: number | null
  label: ValueLabel
  reasons: string[]
  not_included: string[]
}

const ALLOWANCES: readonly CostComponentKey[] = [
  "return_allowance",
  "refund_allowance",
  "chargeback_allowance",
  "other",
]

/** Sum of one allowance over all lines; missing counts as not included, never 0. */
function allowanceTotal(
  lines: readonly ProductSalesLine[],
  key: CostComponentKey,
  notIncluded: Set<string>,
  reasons: string[]
): { amount: number; estimated: boolean } {
  const amounts: number[] = []
  let estimated = false
  for (const l of lines) {
    const c = l.cost.components[key]
    if (c.amount_minor === null || c.class === "missing") {
      notIncluded.add(key)
      continue
    }
    if (c.currency !== l.cost.currency) {
      reasons.push(`${key}_currency_mismatch:${l.cost.variant_id}`)
      continue
    }
    if (c.class !== "known") {
      estimated = true
    }
    amounts.push(mulMinor(c.amount_minor, l.quantity))
  }
  return { amount: sumMinor(amounts), estimated }
}

/** 2.13 All metrics for one product; any missing input gives `incomplete`. */
export function productProfitability(
  input: ProductProfitabilityInput
): ProductProfitability {
  const reasons: string[] = []
  const notIncluded = new Set<string>()
  for (const l of input.lines) {
    if (l.cost.currency !== input.currency) {
      reasons.push(`cost_currency_mismatch:${l.cost.variant_id}`)
    }
  }
  const gross = grossSales(input.lines)
  const net =
    input.refunds_ex_vat_minor === null
      ? null
      : netSales(input.lines, input.refunds_ex_vat_minor)
  if (net === null) {
    reasons.push("refunds_not_checked")
  }
  const c = cogs(
    input.lines.map((l) => ({ cost: l.cost, quantity: l.quantity }))
  )
  reasons.push(...c.reasons)
  let estimated = c.label === "estimated"
  const allowances = ALLOWANCES.map((k) => {
    const a = allowanceTotal(input.lines, k, notIncluded, reasons)
    estimated = estimated || a.estimated
    return a.amount
  })
  if (input.payment_fees_minor === null) {
    reasons.push("payment_fees_unknown")
  }
  if (input.advertising_minor === null) {
    reasons.push("advertising_unknown")
  }
  const complete = reasons.length === 0
  const gp =
    net !== null && c.amount_minor !== null
      ? grossProfit(net, c.amount_minor)
      : null
  const beforeAds =
    complete && gp !== null
      ? contribution(gp, {
          payment_fees_minor: input.payment_fees_minor as number,
          return_allowance_minor: allowances[0],
          refund_allowance_minor: allowances[1],
          chargeback_allowance_minor: allowances[2],
          other_minor: allowances[3],
          advertising_minor: 0,
        })
      : null
  const contrib =
    beforeAds !== null
      ? subMinor(beforeAds, input.advertising_minor as number)
      : null
  const ads = input.advertising_minor
  const customers = input.new_customers
  return {
    formula: PROFITABILITY_FORMULA_ID,
    product_id: input.product_id,
    currency: input.currency,
    gross_sales_minor: gross,
    net_sales_minor: net,
    cogs_minor: c.amount_minor,
    gross_profit_minor: complete ? gp : null,
    gross_margin_bp:
      complete && gp !== null && net !== null ? grossMarginBp(gp, net) : null,
    contribution_minor: contrib,
    contribution_margin_bp:
      contrib !== null && net !== null
        ? contributionMarginBp(contrib, net)
        : null,
    markup_bp:
      complete && net !== null && c.amount_minor !== null
        ? markupBp(net, c.amount_minor)
        : null,
    advertising_minor: ads,
    roas_bp: complete && ads !== null && net !== null ? roasBp(net, ads) : null,
    cac_minor: ads !== null && customers !== null ? cac(ads, customers) : null,
    break_even_cac_minor:
      beforeAds !== null && customers !== null
        ? breakEvenCac(beforeAds, customers)
        : null,
    break_even_roas_bp:
      beforeAds !== null && net !== null
        ? breakEvenRoasBp(net, beforeAds)
        : null,
    label: !complete ? "incomplete" : estimated ? "estimated" : "actual",
    reasons,
    not_included: [...notIncluded].sort(),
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
  /** Sums over the complete products only, shown separately (never as the total). */
  complete_only: { net_sales_minor: number; contribution_minor: number }
  label: ValueLabel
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
    complete_only: { net_sales_minor: net, contribution_minor: contrib },
    label: !all
      ? "incomplete"
      : complete.some((p) => p.label === "estimated")
        ? "estimated"
        : "actual",
    reasons,
  }
}
