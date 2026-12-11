import { marketsOf } from "../types"
import {
  blocked,
  marketNames,
  outcome,
  parseMinor,
  sorted,
  type Rule,
} from "./helpers"

/** Stage 5: market. */

export const marketPrices: Rule = (i) => {
  if (i.variants.length === 0) return blocked("No variants to price.")
  const missing: string[] = []
  const defects: string[] = []
  for (const v of i.variants) {
    for (const m of marketsOf(i)) {
      const rows = i.prices.filter(
        (p) => p.variant_id === v.id && p.market === m
      )
      if (rows.length === 0) {
        missing.push(`${v.id}.${m}`)
        continue
      }
      for (const p of rows) {
        const amount = parseMinor(p.price.amount_minor)
        if (p.price.currency !== "EUR") defects.push(`${v.id}.${m}:currency`)
        else if (amount === null) defects.push(`${v.id}.${m}:amount`)
        else if (amount <= 0n) defects.push(`${v.id}.${m}:not_positive`)
      }
    }
  }
  if (defects.length > 0)
    return outcome(
      "failed",
      "verified",
      "A price is not a positive EUR amount.",
      {
        defects: sorted(defects),
        missing: sorted(missing),
      }
    )
  if (missing.length > 0)
    return blocked("A variant has no price in a market.", {
      missing: sorted(missing),
    })
  return outcome(
    "passed",
    "verified",
    `Every variant has a positive EUR price in ${marketNames(i)}.`,
    {
      variants: i.variants.length,
    }
  )
}

export const marketCategory: Rule = (i) =>
  i.category_ids.length === 0
    ? outcome("failed", "verified", "The product is in no category.")
    : outcome("passed", "verified", "The product is in the category tree.", {
        categories: sorted(i.category_ids),
      })
