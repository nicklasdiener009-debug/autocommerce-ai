import type { StockState } from "../contract"
import { NormaliseError } from "./errors"

/**
 * Stock normalisation (supplier-pipeline.md section 6.4). Missing stock is
 * `unknown`, never "unlimited". Invalid input throws `NormaliseError`
 * (`invalid_quantity`, `conflicting_stock`) so the observation is rejected
 * and the previous stock is kept.
 */

export const STOCK_STATES: readonly StockState[] = [
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
]
export const MAX_QUANTITY = 1_000_000

export type NormalisedStock = {
  stock_state: StockState
  quantity?: number
  warnings: string[]
}

const key = (s: string) =>
  s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ")

/** Integer 0..1,000,000 from a number or a digits-only string; absent stays absent. */
export function normaliseQuantity(q: unknown): number | undefined {
  if (q === undefined || q === null || q === "") return undefined
  let n: number
  if (typeof q === "number") n = q
  else if (typeof q === "string" && /^\s*[0-9]{1,7}\s*$/.test(q)) n = Number(q)
  else
    throw new NormaliseError("invalid_quantity", "quantity must be an integer")
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_QUANTITY)
    throw new NormaliseError(
      "invalid_quantity",
      `quantity must be an integer from 0 to ${MAX_QUANTITY}`
    )
  return n === 0 ? 0 : n // -0 becomes 0
}

/**
 * `state` is the supplier's word (or a canonical state), mapped through
 * `MappingConfig.stock_states` case-insensitively. An unmapped word gives
 * `unknown` with warning `unmapped_stock_state` (never a guess). Without a
 * state, a quantity decides: > 0 in stock, 0 out of stock.
 */
export function normaliseStock(
  state: unknown,
  quantity: unknown,
  map: Record<string, StockState> = {}
): NormalisedStock {
  const warnings: string[] = []
  const qty = normaliseQuantity(quantity)
  let st: StockState | undefined
  if (typeof state === "string" && state.trim() !== "") {
    const k = key(state)
    const mapped = Object.entries(map).find(([word]) => key(word) === k)?.[1]
    if (mapped && STOCK_STATES.includes(mapped)) st = mapped
    else if ((STOCK_STATES as string[]).includes(k)) st = k as StockState
    else {
      st = "unknown"
      warnings.push("unmapped_stock_state")
    }
  } else if (state !== undefined && state !== null && state !== "") {
    throw new NormaliseError("invalid_quantity", "stock state must be text")
  }
  if (st === undefined)
    st = qty === undefined ? "unknown" : qty > 0 ? "in_stock" : "out_of_stock"
  if (st === "out_of_stock" && qty !== undefined && qty > 0)
    throw new NormaliseError(
      "conflicting_stock",
      "quantity above 0 with state out_of_stock"
    )
  return qty === undefined
    ? { stock_state: st, warnings }
    : { stock_state: st, quantity: qty, warnings }
}
