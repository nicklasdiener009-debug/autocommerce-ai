import { MedusaError } from "@medusajs/framework/utils"

/**
 * EUR amount conversion between Medusa amounts and Stripe minor units (cents).
 *
 * Contract (first-shopping-journey.md section 1.2): no floating point. Medusa
 * amounts arrive as numbers, numeric strings or BigNumber-like objects; we turn
 * them into a decimal string and do the arithmetic on BigInt digits.
 */

type AmountLike =
  | number
  | string
  | bigint
  | { toString(): string; numeric?: number; raw?: { value?: string | number } }
  | { value: string | number }

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/** Exact decimal string of a Medusa amount (no float rounding); exported for invoicing (B144-01). */
export function toDecimalString(amount: AmountLike): string {
  if (typeof amount === "bigint") {
    return amount.toString()
  }
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "amount must be finite"
      )
    }
    // Numbers come from Medusa's BigNumber.numeric or JSON. toFixed would round
    // through binary floating point, so use the shortest exact representation.
    const s = String(amount)
    if (/e/i.test(s)) {
      // Expand exponent notation (e.g. 1e-7, 1.5e21) without float maths.
      return expandExponent(s)
    }
    return s
  }
  if (typeof amount === "string") {
    return /e/i.test(amount) ? expandExponent(amount.trim()) : amount.trim()
  }
  if (amount && typeof amount === "object") {
    const raw = (amount as { raw?: { value?: string | number } }).raw
    if (raw && raw.value !== undefined) {
      return toDecimalString(raw.value)
    }
    if ("value" in amount && amount.value !== undefined) {
      return toDecimalString(amount.value as string | number)
    }
    return toDecimalString(String(amount))
  }
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    "unsupported amount type"
  )
}

function expandExponent(s: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(s)
  if (!m) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid amount")
  }
  const [, sign, int, frac = "", expStr] = m
  const exp = parseInt(expStr, 10)
  let digits = int + frac
  let point = int.length + exp
  if (point <= 0) {
    digits = "0".repeat(-point + 1) + digits
    point = 1
  } else if (point > digits.length) {
    digits = digits + "0".repeat(point - digits.length)
  }
  const out =
    digits.slice(0, point) +
    (point < digits.length ? "." + digits.slice(point) : "")
  return sign + out
}

/**
 * Convert a Medusa EUR amount (major units) to integer cents, rounding half up
 * (away from zero) at the third decimal, as Medusa's own currency rounding does.
 */
export function toCents(amount: AmountLike): number {
  const s = toDecimalString(amount)
  const m = DECIMAL.exec(s)
  if (!m) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid amount")
  }
  const [, sign, int, frac = ""] = m
  const padded = (frac + "000").slice(0, 3)
  let cents = BigInt(int) * 100n + BigInt(padded.slice(0, 2))
  // Only the third decimal decides rounding (half up, away from zero).
  if (Number(padded[2]) >= 5) {
    cents += 1n
  }
  if (sign === "-" && cents !== 0n) {
    cents = -cents
  }
  if (
    cents > BigInt(Number.MAX_SAFE_INTEGER) ||
    cents < -BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "amount out of range")
  }
  return Number(cents)
}

/** Convert integer cents back to a Medusa decimal string, e.g. 1234 -> "12.34". */
export function fromCents(cents: number | string): string {
  const s = String(cents).trim()
  if (!/^-?\d+$/.test(s)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "cents must be an integer"
    )
  }
  const neg = s.startsWith("-")
  const digits = (neg ? s.slice(1) : s).padStart(3, "0")
  const out = `${digits.slice(0, -2).replace(/^0+(?=\d)/, "")}.${digits.slice(-2)}`
  return neg && /[1-9]/.test(digits) ? `-${out}` : out
}
