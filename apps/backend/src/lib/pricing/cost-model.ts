import { z } from "@medusajs/framework/zod"
import { sumMinor } from "../ops/money"
import {
  isSupportedCurrency,
  type SupportedCurrency,
} from "../currency/exponents"

/**
 * Cost model `cost-v1` (commerce-operations.md section 7.1, frozen v1):
 * per variant, store and market. A missing mandatory component makes the
 * result `incomplete`, never 0. Formulas: FORMULAS.md section 1.
 */
export const COST_MODEL_VERSION = "cost-v1"

export const COST_COMPONENT_KEYS = [
  "supplier_cost",
  "supplier_shipping",
  "payment_fee",
  "fx_cost",
  "packaging",
  "return_allowance",
  "refund_allowance",
  "chargeback_allowance",
  "advertising_allocation",
  "other",
] as const
export type CostComponentKey = (typeof COST_COMPONENT_KEYS)[number]

/** Without these three no unit cost can be stated. */
export const MANDATORY_COMPONENTS: readonly CostComponentKey[] = [
  "supplier_cost",
  "supplier_shipping",
  "payment_fee",
]

/** Landed cost of the goods (FORMULAS.md 2.3). */
export const COGS_COMPONENTS: readonly CostComponentKey[] = [
  "supplier_cost",
  "supplier_shipping",
  "fx_cost",
  "packaging",
]

export const COST_CLASSES = [
  "known",
  "estimated",
  "allocated",
  "missing",
  "historical",
] as const
export type CostClass = (typeof COST_CLASSES)[number]

export type CostComponent = {
  /** Integer minor units, 0 or more; null exactly when `class` is `missing`. */
  amount_minor: number | null
  currency: SupportedCurrency
  class: CostClass
  source_ref: string | null
}

export type CostModel = {
  version: typeof COST_MODEL_VERSION
  variant_id: string
  store_id: string
  market: string
  /** Currency every component must already be in (convert first). */
  currency: SupportedCurrency
  components: Record<CostComponentKey, CostComponent>
}

/** Evidence label (contract 2.5). */
export type ValueLabel = "actual" | "estimated" | "incomplete"

const componentSchema = z
  .object({
    amount_minor: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    currency: z
      .string()
      .refine(isSupportedCurrency, { message: "unsupported_currency" }),
    class: z.enum(COST_CLASSES),
    source_ref: z.string().min(1).max(256).nullable(),
  })
  .strict()
  .refine((c) => (c.amount_minor === null) === (c.class === "missing"), {
    message: "amount_minor is null exactly when class is missing",
  })

export const costModelSchema = z
  .object({
    version: z.literal(COST_MODEL_VERSION),
    variant_id: z.string().min(1).max(128),
    store_id: z.string().min(1).max(128),
    market: z.string().min(1).max(16),
    currency: z
      .string()
      .refine(isSupportedCurrency, { message: "unsupported_currency" }),
    components: z
      .object(
        Object.fromEntries(
          COST_COMPONENT_KEYS.map((k) => [k, componentSchema])
        ) as Record<CostComponentKey, typeof componentSchema>
      )
      .strict(),
  })
  .strict()

/** Validates untrusted cost model input; returns the issues on failure. */
export function parseCostModel(
  input: unknown
): { ok: true; model: CostModel } | { ok: false; issues: string[] } {
  const parsed = costModelSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map(
        (i) => `${i.path.join(".")}: ${i.message}`
      ),
    }
  }
  return { ok: true, model: parsed.data as CostModel }
}

export type CostEvaluation = {
  version: typeof COST_MODEL_VERSION
  currency: SupportedCurrency
  status: "complete" | "incomplete"
  /** Sum of the selected components; null when incomplete. Never 0 for missing. */
  total_minor: number | null
  /** Sum of the components that are present and in the model currency. */
  partial_total_minor: number
  /** Mandatory components that are missing. */
  missing: CostComponentKey[]
  /** Components present in another currency (convert them first). */
  currency_mismatch: CostComponentKey[]
  /** Optional components that are missing and therefore not included. */
  not_included: CostComponentKey[]
  label: ValueLabel
}

/**
 * Sums the selected components (all by default). Rules:
 * - a missing mandatory component, or any present component in another
 *   currency, makes the result `incomplete` with `total_minor: null`;
 * - a missing optional component is listed in `not_included`, never 0;
 * - label `actual` only when every included component is `known` and none
 *   is missing (an optional one missing caps it at `estimated`), else
 *   `estimated` (estimated, allocated or historical), else `incomplete`.
 */
export function evaluateCostModel(
  model: CostModel,
  keys: readonly CostComponentKey[] = COST_COMPONENT_KEYS
): CostEvaluation {
  const missing: CostComponentKey[] = []
  const mismatch: CostComponentKey[] = []
  const notIncluded: CostComponentKey[] = []
  const amounts: number[] = []
  let allKnown = true
  for (const key of keys) {
    const c = model.components[key]
    if (c.class === "missing" || c.amount_minor === null) {
      if (MANDATORY_COMPONENTS.includes(key)) {
        missing.push(key)
      } else {
        notIncluded.push(key)
      }
      continue
    }
    if (c.currency !== model.currency) {
      mismatch.push(key)
      continue
    }
    if (c.class !== "known") {
      allKnown = false
    }
    amounts.push(c.amount_minor)
  }
  const partial = sumMinor(amounts)
  const complete = missing.length === 0 && mismatch.length === 0
  return {
    version: COST_MODEL_VERSION,
    currency: model.currency,
    status: complete ? "complete" : "incomplete",
    total_minor: complete ? partial : null,
    partial_total_minor: partial,
    missing,
    currency_mismatch: mismatch,
    not_included: notIncluded,
    // A missing optional component means the total may be too low: at most estimated.
    label: !complete
      ? "incomplete"
      : allKnown && notIncluded.length === 0
        ? "actual"
        : "estimated",
  }
}
