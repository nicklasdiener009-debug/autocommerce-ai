import { exponentOf, isSupportedCurrency } from "../currency"

/**
 * Exact conversion of a Medusa major-unit amount (number, decimal string or
 * BigNumber-like `{value}` / `{numeric}`) to integer minor units, with no
 * floating-point arithmetic (contract principle 4). Null when the amount is
 * not exact at the currency's exponent, negative, or out of the safe range.
 */
export function medusaAmountToMinor(
  amount: unknown,
  currency: string
): number | null {
  if (!isSupportedCurrency(currency)) return null
  let s: string | null = null
  if (amount && typeof amount === "object") {
    const o = amount as { value?: unknown; numeric?: unknown }
    s =
      o.value !== undefined
        ? String(o.value)
        : o.numeric !== undefined
          ? String(o.numeric)
          : null
  } else if (typeof amount === "number" && Number.isFinite(amount))
    s = String(amount)
  else if (typeof amount === "string") s = amount
  const m = s ? /^([0-9]{1,15})(?:\.([0-9]+))?$/.exec(s.trim()) : null
  if (!m) return null
  const exp = exponentOf(currency)
  const frac = (m[2] ?? "").replace(/0+$/, "")
  if (frac.length > exp) return null
  const n = Number(
    BigInt(m[1]) * 10n ** BigInt(exp) + BigInt(frac.padEnd(exp, "0") || "0")
  )
  return Number.isSafeInteger(n) ? n : null
}
