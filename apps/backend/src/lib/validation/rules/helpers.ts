import { CHECKS, type CheckId } from "../checks"
import { marketsOf } from "../types"
import type {
  Attestation,
  AttestationKind,
  CheckResult,
  CheckStatus,
  EvidenceClass,
  ValidationInputs,
} from "../types"

/**
 * What a rule decides; `index.ts` adds the check ID, stage and mandatory flag
 * from the catalogue. Pure data, no I/O.
 */
export type Outcome = {
  status: CheckStatus
  evidence: EvidenceClass
  message: string
  details: Record<string, unknown>
}
export type Rule = (i: ValidationInputs) => Outcome

/** "NL and DE", or the store's market alone. */
export const marketNames = (i: Pick<ValidationInputs, "markets">): string =>
  marketsOf(i)
    .map((m) => m.toUpperCase())
    .join(" and ")

export const outcome = (
  status: CheckStatus,
  evidence: EvidenceClass,
  message: string,
  details: Record<string, unknown> = {}
): Outcome => ({ status, evidence, message, details })

/** Missing evidence: never a pass, never a defect (section 7.1). */
export const blocked = (
  message: string,
  details: Record<string, unknown> = {}
): Outcome => outcome("blocked", "unknown", message, details)

/** Worst first. `pending` and `expired` belong to runs, not checks. */
export const STATUS_ORDER: readonly CheckStatus[] = [
  "failed",
  "blocked",
  "requires_owner_approval",
  "passed_with_warnings",
  "passed",
]

/** The worst of the statuses; `passed` when there are none. */
export function worstOf(statuses: readonly CheckStatus[]): CheckStatus {
  let worst: CheckStatus = "passed"
  for (const s of statuses) {
    if (STATUS_ORDER.indexOf(s) < STATUS_ORDER.indexOf(worst)) worst = s
  }
  return worst
}

export function toResult(id: CheckId, o: Outcome): CheckResult {
  const { stage, mandatory } = CHECKS[id]
  // An optional check can only pass or warn (section 7.1).
  const status: CheckStatus =
    mandatory || o.status === "passed" || o.status === "passed_with_warnings"
      ? o.status
      : "passed_with_warnings"
  return {
    check_id: id,
    stage,
    mandatory,
    status,
    evidence: o.evidence,
    details: o.details,
    message: o.message,
  }
}

/**
 * Characters that show nothing: format characters (Cf: soft hyphen, zero-width
 * and bidi controls, BOM, tags), Unicode's default ignorables (variation
 * selectors, Hangul fillers, combining grapheme joiner) and control characters
 * other than white space.
 */
const INVISIBLE =
  /[\p{Cf}\p{Default_Ignorable_Code_Point}]|(?![\s\u0085])\p{Cc}/gu

/** Text without invisible characters; the blank braille cell is a space. */
export const stripInvisible = (s: string): string =>
  s.replace(INVISIBLE, "").replace(/\u2800/g, " ")

/** Text that shows nothing is missing text (section 7.1). */
export const isBlank = (s: string | null | undefined): boolean =>
  s == null || stripInvisible(s).trim() === ""

/** A decimal integer string (optionally negative) as a bigint, else null. */
export function parseMinor(s: string | null | undefined): bigint | null {
  if (typeof s !== "string" || !/^-?\d+$/.test(s.trim())) return null
  return BigInt(s.trim())
}

/** Milliseconds for an ISO time, or null when missing or unparsable. */
export function parseTime(s: string | null | undefined): number | null {
  if (!s) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}

export const cmp = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

export const sorted = (xs: readonly string[]): string[] => [...xs].sort(cmp)

/** Observation inside `[now - maxAgeMinutes, now]`; unknown or future is not fresh. */
export function isFresh(
  observedAt: string | null,
  now: string,
  maxAgeMinutes: number
): boolean {
  const t = parseTime(observedAt)
  const n = parseTime(now)
  if (t === null || n === null) return false
  const ageMs = n - t
  return ageMs >= 0 && ageMs <= maxAgeMinutes * 60_000
}

/** Longest text field the text rules screen; longer is `blocked`, not scanned. */
export const TEXT_MAX_CHARS = 10_000

/**
 * Text ready for the text rules: invisible characters removed, NFC. Null when
 * the raw text is over `TEXT_MAX_CHARS` (checked first, so a huge field costs
 * nothing).
 */
export function prepareText(text: string): string | null {
  if (text.length > TEXT_MAX_CHARS) return null
  return stripInvisible(text).normalize("NFC")
}

/**
 * The admin decision that counts for `kind`: the latest one made on the
 * current catalogue hash; decisions on other hashes are ignored. At the same
 * instant a rejection wins.
 */
export function currentDecision(
  i: ValidationInputs,
  kind: AttestationKind
): Attestation | null {
  const time = (a: Attestation) =>
    parseTime(a.decided_at) ?? Number.NEGATIVE_INFINITY
  let best: Attestation | null = null
  for (const a of i.attestations) {
    if (a.kind !== kind || a.catalogue_hash !== i.catalogue_hash) continue
    if (
      best === null ||
      time(a) > time(best) ||
      (time(a) === time(best) &&
        a.decision === "rejected" &&
        best.decision !== "rejected")
    )
      best = a
  }
  return best
}

/** The only local image form: a bundled demo SVG (section 7.1, "Images"). */
const DEMO_PATH = /^\/demo\/[A-Za-z0-9._-]+\.svg$/
export const isDemoPath = (url: string): boolean => DEMO_PATH.test(url)
