import { MARKETS, type Market } from "../types"
import { blocked, cmp, outcome, parseMinor, sorted, type Rule } from "./helpers"

/** Stage 8: shipping. */

export const shippingOption: Rule = (i) => {
  const missing: Market[] = []
  const demoOnly: Market[] = []
  for (const m of MARKETS) {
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
    "A shipping option exists for NL and DE."
  )
}

export const shippingCost: Rule = (i) => {
  const missing: Market[] = []
  const invalid: Market[] = []
  const entered: Record<string, string> = {}
  for (const m of MARKETS) {
    // Latest row wins; ties break on ID so input order cannot matter.
    const rows = i.cost_inputs
      .filter(
        (c) =>
          c.kind === "shipping_cost_minor" &&
          c.market === m &&
          c.link_id === i.link_id
      )
      .sort((a, b) => cmp(b.entered_at + b.id, a.entered_at + a.id))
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
