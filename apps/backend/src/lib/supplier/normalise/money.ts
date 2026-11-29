import type { Money } from "../contract"
import { NormaliseError, attempt, type Outcome } from "./errors"

/**
 * Money normalisation (supplier-pipeline.md section 6.3). Amounts are integer
 * minor units held as strings and computed with `bigint`; a JS `number` is
 * never used for an amount. No currency conversion, no exchange rates.
 */

/** Active ISO 4217 codes with their minor digits (default 2). */
const MINOR_0 =
  "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF"
const MINOR_3 = "BHD IQD JOD KWD LYD OMR TND"
const MINOR_4 = "CLF UYW"
const MINOR_2 =
  "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BOV BRL " +
  "BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP " +
  "DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR " +
  "ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD " +
  "MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN " +
  "PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP " +
  "STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VES VED " +
  "WST XCD XCG YER ZAR ZMW ZWG"

export const ISO_4217_MINOR_DIGITS: ReadonlyMap<string, number> = new Map([
  ...MINOR_0.split(" ").map((c) => [c, 0] as const),
  ...MINOR_2.split(" ").map((c) => [c, 2] as const),
  ...MINOR_3.split(" ").map((c) => [c, 3] as const),
  ...MINOR_4.split(" ").map((c) => [c, 4] as const),
])

/** Currencies every supplier may use; others must be in the supplier's `currencies`. */
export const BASE_CURRENCIES: readonly string[] = ["EUR"]
/** Upper bound per unit: 10,000,000.00 in major units. */
export const MAX_MAJOR_AMOUNT = 10_000_000n

export type MoneyFormat = {
  decimal_separator: "." | ","
  thousands_separator?: "" | "." | "," | " "
}

export type MoneyOptions = MoneyFormat & {
  /** The supplier's declared currencies (upper case ISO 4217). */
  allowed_currencies?: readonly string[]
}

export function minorDigits(currency: string): number {
  const d = ISO_4217_MINOR_DIGITS.get(currency)
  if (d === undefined)
    throw new NormaliseError("invalid_currency", "unknown ISO 4217 currency")
  return d
}

/** Validates a currency code: ISO 4217, upper case, and allowed for the supplier. */
export function normaliseCurrency(
  code: unknown,
  allowed: readonly string[] = []
): string {
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code.trim()))
    throw new NormaliseError(
      "invalid_currency",
      "currency must be an upper-case ISO 4217 code"
    )
  const c = code.trim()
  minorDigits(c)
  if (!BASE_CURRENCIES.includes(c) && !allowed.includes(c))
    throw new NormaliseError(
      "invalid_currency",
      "currency is not configured for this supplier"
    )
  return c
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Parses a supplier amount text into minor units: `"1.234,50"` with
 * `{decimal_separator: ",", thousands_separator: "."}` and EUR gives
 * `{currency: "EUR", amount_minor: "123450"}`. Throws `NormaliseError`
 * (`invalid_currency`, `invalid_amount`); never guesses a separator.
 */
export function parseMoney(
  text: string,
  currency: string,
  opts: MoneyOptions
): Money {
  const cur = normaliseCurrency(currency, opts.allowed_currencies)
  const digits = minorDigits(cur)
  if (typeof text !== "string")
    throw new NormaliseError("invalid_amount", "amount must be text")
  const dec = opts.decimal_separator
  const thou = opts.thousands_separator ?? ""
  if (thou === dec)
    throw new NormaliseError(
      "invalid_amount",
      "decimal and thousands separators must differ"
    )
  const s = text.replace(/[  ]/g, " ").trim()
  const intPart = thou
    ? `(?:\\d{1,3}(?:${escape(thou)}\\d{3})+|\\d+)`
    : "\\d+"
  const frac = digits > 0 ? `(?:${escape(dec)}(\\d{1,${digits}}))?` : ""
  const m = new RegExp(`^(${intPart})${frac}$`).exec(s)
  if (!m)
    throw new NormaliseError(
      "invalid_amount",
      "amount is not a plain decimal in the configured format"
    )
  const whole = BigInt(thou ? m[1].split(thou).join("") : m[1])
  const fraction = BigInt((m[2] ?? "").padEnd(digits, "0") || "0")
  const minor = whole * 10n ** BigInt(digits) + fraction
  return { currency: cur, amount_minor: checkAmount(minor, digits) }
}

function checkAmount(minor: bigint, digits: number): string {
  if (minor <= 0n)
    throw new NormaliseError("invalid_amount", "amount must be greater than 0")
  if (minor > MAX_MAJOR_AMOUNT * 10n ** BigInt(digits))
    throw new NormaliseError("invalid_amount", "amount exceeds the upper bound")
  return minor.toString()
}

export function tryParseMoney(
  text: string,
  currency: string,
  opts: MoneyOptions
): Outcome<Money> {
  return attempt(() => parseMoney(text, currency, opts))
}

/** Validates an already canonical `Money` (integer string, > 0, bounded). */
export function validateMoney(
  value: Money,
  allowed: readonly string[] = []
): Money {
  const cur = normaliseCurrency(value?.currency, allowed)
  const a = value?.amount_minor
  if (typeof a !== "string" || !/^[0-9]{1,20}$/.test(a))
    throw new NormaliseError(
      "invalid_amount",
      "amount_minor must be an integer string"
    )
  return {
    currency: cur,
    amount_minor: checkAmount(BigInt(a), minorDigits(cur)),
  }
}

/** Minor units back to a `.`-separated decimal string ("12.95"). */
export function formatMinor(m: Money): string {
  const digits = minorDigits(m.currency)
  const v = BigInt(m.amount_minor)
  if (digits === 0) return v.toString()
  const base = 10n ** BigInt(digits)
  return `${v / base}.${(v % base).toString().padStart(digits, "0")}`
}

/** Change from `from` to `to` in basis points, rounded toward zero (integer). */
export function changeBasisPoints(from: Money, to: Money): number {
  if (from.currency !== to.currency)
    throw new NormaliseError("invalid_currency", "currencies differ")
  const a = BigInt(from.amount_minor)
  const b = BigInt(to.amount_minor)
  return Number(((b - a) * 10_000n) / a)
}
