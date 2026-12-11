import { marketsOf, type Market } from "../types"
import {
  blocked,
  marketNames,
  cmp,
  outcome,
  parseMinor,
  sorted,
  type Rule,
} from "./helpers"

/** Stage 8: shipping. */

export const shippingOption: Rule = (i) => {
  const missing: Market[] = []
  const demoOnly: Market[] = []
  for (const m of marketsOf(i)) {
    const options = i.shipping_options.filter((o) => o.market === m)
    if (options.length === 0) missing.push(m)
    else if (options.every((o) => o.is_demo)) demoOnly.push(m)
  }
  if (missing.length > 0)
    return blocked("No shipping option for a market.", {
      missing_markets: missing,
    })
  if (demoOnly.length > 0)
    return outcome(
      "passed_with_warnings",
      "verified",
      "Only the demo shipping option exists.",
      {
        demo_markets: demoOnly,
      }
    )
  return outcome(
    "passed",
    "verified",
    `A shipping option exists for ${marketNames(i)}.`
  )
}

export const shippingCost: Rule = (i) => {
  const missing: Market[] = []
  const invalid: Market[] = []
  const entered: Record<string, string> = {}
  for (const m of marketsOf(i)) {
    // Latest row wins; ties break on ID so input order cannot matter.
    const time = (c: { entered_at: string }) => {
      const t = Date.parse(c.entered_at)
      return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY
    }
    const rows = i.cost_inputs
      .filter(
        (c) =>
          c.kind === "shipping_cost_minor" &&
          c.market === m &&
          c.link_id === i.link_id
      )
      .sort((a, b) => {
        const d = time(b) - time(a)
        return Number.isNaN(d) || d === 0 ? cmp(b.id, a.id) : d < 0 ? -1 : 1
      })
    const latest = rows[0]
    if (!latest) {
      missing.push(m)
      continue
    }
    const v = parseMinor(latest.value)
    if (v === null || v < 0n) invalid.push(m)
    else entered[m] = latest.value
  }
  if (invalid.length > 0)
    return outcome(
      "failed",
      "assumed",
      "An entered shipping cost is not a non-negative integer.",
      {
        invalid_markets: invalid,
        missing_markets: missing,
      }
    )
  if (missing.length > 0)
    return blocked("No entered shipping cost for a market.", {
      missing_markets: sorted(missing),
    })
  return outcome(
    "passed_with_warnings",
    "assumed",
    "Shipping cost is an entered assumption.",
    {
      entered_minor: entered,
    }
  )
}
