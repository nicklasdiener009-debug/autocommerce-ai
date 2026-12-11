import type { AcRequest } from "./ac-api"

/** Evidence labels (contract 2.5), shown exactly as they are. */
export const EVIDENCE_LABELS = [
  "actual",
  "estimated",
  "pending",
  "incomplete",
  "simulated",
  "unknown",
] as const
export type EvidenceLabel = (typeof EVIDENCE_LABELS)[number]

/**
 * A record produced by a simulation path carries `kind`, `connector_kind`,
 * `source`, `mode` or `effect_mode` = "simulation" (contract 1.3); the
 * control centre prints SIMULATED next to it and never shows it as live.
 */
export function isSimulated(record: unknown): boolean {
  if (!record || typeof record !== "object") return false
  const r = record as Record<string, unknown>
  return ["kind", "connector_kind", "source", "mode", "effect_mode"].some(
    (k) => r[k] === "simulation"
  )
}

/** The label a record states itself, or the given default (live reads are `actual`). */
export function labelOf(
  record: unknown,
  fallback: EvidenceLabel = "actual"
): EvidenceLabel {
  if (isSimulated(record)) return "simulated"
  const own = (record as { label?: unknown } | null)?.label
  if (
    typeof own === "string" &&
    (EVIDENCE_LABELS as readonly string[]).includes(own)
  ) {
    return own as EvidenceLabel
  }
  return fallback
}

const exponentCache = new Map<string, number>()

/** ISO 4217 minor-unit exponent (2 for eur, 0 for jpy). */
export function currencyExponent(currency: string): number {
  const c = currency.toUpperCase()
  const hit = exponentCache.get(c)
  if (hit !== undefined) return hit
  let exp = 2
  try {
    exp =
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: c,
      }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    exp = 2
  }
  exponentCache.set(c, exp)
  return exp
}

/**
 * Integer minor units to a decimal string without floating point
 * (contract 1.4): 12345 eur → "123.45", -5 eur → "-0.05".
 */
export function minorToDecimal(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor))
    throw new Error("amount_minor must be a safe integer")
  const exp = currencyExponent(currency)
  const neg = amountMinor < 0
  const digits = String(Math.abs(amountMinor))
  if (exp === 0) return `${neg ? "-" : ""}${digits}`
  const padded = digits.padStart(exp + 1, "0")
  const whole = padded.slice(0, padded.length - exp)
  const frac = padded.slice(padded.length - exp)
  return `${neg ? "-" : ""}${whole}.${frac}`
}

/** Display money in the admin's language; the exact decimal string is formatted, never a float. */
export function formatMinor(
  amountMinor: number | null | undefined,
  currency: string | null | undefined,
  locale = "en"
): string {
  if (amountMinor === null || amountMinor === undefined || !currency) return "—"
  if (!Number.isSafeInteger(amountMinor) || !/^[a-z]{3}$/i.test(currency))
    return "—"
  const decimal = minorToDecimal(amountMinor, currency)
  try {
    const fmt = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currency.toUpperCase(),
    }) as Intl.NumberFormat & { format(v: string | number): string }
    return fmt.format(decimal as unknown as number)
  } catch {
    return `${decimal} ${currency.toUpperCase()}`
  }
}

/** Basis points to a percent string (10000 = 100 %), integer arithmetic only. */
export function bpToPercent(bp: number): string {
  if (!Number.isSafeInteger(bp)) return "—"
  const neg = bp < 0
  const s = String(Math.abs(bp)).padStart(3, "0")
  return `${neg ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)} %`
}

export type Freshness = { seconds: number; stale: boolean }

/** How old a read is; older than `staleAfterS` (default 300 s) is stale. */
export function freshness(
  fetchedAt: number | string | Date,
  now: number | Date = Date.now(),
  staleAfterS = 300
): Freshness {
  const t =
    fetchedAt instanceof Date
      ? fetchedAt.getTime()
      : typeof fetchedAt === "string"
        ? Date.parse(fetchedAt)
        : fetchedAt
  const n = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(t) || t <= 0)
    return { seconds: Number.POSITIVE_INFINITY, stale: true }
  const seconds = Math.max(0, Math.floor((n - t) / 1000))
  return { seconds, stale: seconds > staleAfterS }
}

/** Locale date-time for display; "—" for missing or invalid values. */
export function formatDateTime(v: unknown, locale = "en"): string {
  if (typeof v !== "string" && !(v instanceof Date)) return "—"
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return "—"
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d)
}

/**
 * The exact request a control will send, for its confirmation dialog
 * (brief item 3): method, path with query, scope header and body.
 */
export function describeRequest(req: AcRequest): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") qs.append(k, String(v))
  }
  const q = qs.toString()
  const lines = [`${req.method} ${req.path}${q ? `?${q}` : ""}`]
  for (const [k, v] of Object.entries(req.headers ?? {}))
    lines.push(`${k}: ${v}`)
  if (req.method === "POST") lines.push(JSON.stringify(req.body ?? {}, null, 2))
  return lines.join("\n")
}

/** Pretty JSON of already-redacted values for display (approvals' params_view). */
export function prettyJson(v: unknown): string {
  try {
    return JSON.stringify(v ?? {}, null, 2)
  } catch {
    return "{}"
  }
}
