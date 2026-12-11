import { LOCALES, type Locale } from "../types"
import { screenClaims } from "./claims"
import { blocked, cmp, isBlank, outcome, sorted, type Rule } from "./helpers"

/** Stage 4: content (images are in `images.ts`). */

const FIELDS = ["title", "description"] as const

export const contentLocalesComplete: Rule = (i) => {
  const missingRows: Locale[] = []
  const blankFields: string[] = []
  for (const locale of LOCALES) {
    const row = i.content[locale]
    if (!row) {
      missingRows.push(locale)
      continue
    }
    for (const f of FIELDS)
      if (isBlank(row[f])) blankFields.push(`${locale}.${f}`)
  }
  if (blankFields.length > 0)
    return outcome("failed", "verified", "A title or description is blank.", {
      blank: sorted(blankFields),
      missing_rows: missingRows,
    })
  if (missingRows.length > 0)
    return blocked("No stored content for a locale.", {
      missing_rows: missingRows,
    })
  return outcome(
    "passed",
    "verified",
    "de-DE and nl-NL title and description present."
  )
}

const normKey = (s: string) => s.trim().toLowerCase()

export const contentVariantOptions: Rule = (i) => {
  if (i.variants.length === 0) return blocked("No variants to check.")
  const titleSets = i.variants.map((v) =>
    JSON.stringify(Object.keys(v.options).map(normKey).sort())
  )
  const sameTitles = new Set(titleSets).size === 1
  const blank = i.variants
    .filter((v) => Object.values(v.options).some(isBlank))
    .map((v) => v.id)
  const combos = new Map<string, string[]>()
  for (const v of i.variants) {
    const key = JSON.stringify(
      Object.entries(v.options)
        .map(([k, val]) => [normKey(k), normKey(val ?? "")])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    )
    combos.set(key, [...(combos.get(key) ?? []), v.id])
  }
  const duplicates = sorted(
    [...combos.values()].filter((l) => l.length > 1).flat()
  )
  if (!sameTitles || blank.length > 0 || duplicates.length > 0)
    return outcome(
      "failed",
      "verified",
      "Variant options are incomplete or not unique.",
      {
        same_option_titles: sameTitles,
        variants_with_blank_value: sorted(blank),
        variants_with_duplicate_combination: duplicates,
      }
    )
  return outcome(
    "passed",
    "verified",
    "Variant options are complete and unique.",
    {
      variants: i.variants.length,
    }
  )
}

const HTML_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|<!--/i
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u
const URL_SCHEME_OR_WWW = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+/i
const BARE_DOMAIN =
  /(?<![\p{L}\p{N}@.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|nl|de|eu|net|org|shop|store|info|biz|io|be|at|ch)(?![\p{L}\p{N}-])/iu
/** A digit run that may contain separators; judged by `looksLikePhone`. */
const DIGIT_RUN = /\+?\d[\d\s().\/-]{6,}\d/g

/**
 * A run is a phone number when it starts with `+` or a `0` (national or
 * `00` prefix) and has 9 to 15 digits. Quantities ("300 ml"), dimensions
 * ("10 x 20 cm"), standards ("EN 71-3"), dates and GTINs do not match.
 */
function looksLikePhone(run: string): boolean {
  const digits = run.replace(/\D/g, "")
  return (
    digits.length >= 9 &&
    digits.length <= 15 &&
    (run.startsWith("+") || run.startsWith("0"))
  )
}

function textFindings(text: string): string[] {
  const kinds: string[] = []
  if (HTML_TAG.test(text)) kinds.push("html")
  if (EMAIL.test(text)) kinds.push("email")
  if ((text.match(DIGIT_RUN) ?? []).some(looksLikePhone)) kinds.push("phone")
  if (URL_SCHEME_OR_WWW.test(text) || BARE_DOMAIN.test(text)) kinds.push("url")
  return kinds
}

/** The stored text of both locales, `[locale.field, text]`, rows that exist. */
function texts(i: Parameters<Rule>[0]): [string, string][] {
  const out: [string, string][] = []
  for (const locale of LOCALES) {
    const row = i.content[locale]
    if (!row) continue
    for (const f of FIELDS) {
      const t = row[f]
      if (t) out.push([`${locale}.${f}`, t])
    }
  }
  return out
}

const missingRows = (i: Parameters<Rule>[0]): Locale[] =>
  LOCALES.filter((l) => !i.content[l])

export const contentCleanText: Rule = (i) => {
  // Findings carry the kind only, never the matched text (contact details).
  const findings = texts(i).flatMap(([field, text]) =>
    textFindings(text).map((kind) => ({ field, kind }))
  )
  findings.sort((a, b) => cmp(a.field + a.kind, b.field + b.kind))
  if (findings.length > 0)
    return outcome(
      "failed",
      "verified",
      "Text contains HTML, contact details or links.",
      {
        findings,
      }
    )
  const missing = missingRows(i)
  if (missing.length > 0)
    return blocked("No stored content for a locale.", { missing_rows: missing })
  return outcome(
    "passed",
    "verified",
    "No HTML, contact details or links in text."
  )
}

export const contentClaims: Rule = (i) => {
  const matches = texts(i).flatMap(([field, text]) => {
    const [locale, name] = field.split(".")
    return screenClaims(text).map((m) => ({ locale, field: name, ...m }))
  })
  const key = (m: (typeof matches)[number]) =>
    `${m.locale}.${m.field}.${m.group}.${m.term}`
  matches.sort((a, b) => cmp(key(a), key(b)))
  const missing = missingRows(i)
  // An unscreened locale could hide a claim, so this stays blocked even when
  // the other locale has matches (removing evidence never improves a status).
  if (missing.length > 0)
    return blocked("A locale has no stored content to screen.", {
      missing_rows: missing,
      matches,
    })
  if (matches.length > 0) {
    // An admin decision counts only for the exact content it was made on.
    const current = i.attestations.filter(
      (a) => a.kind === "claims" && a.catalogue_hash === i.catalogue_hash
    )
    const details = { screen: "keyword", matches }
    if (current.some((a) => a.decision === "rejected"))
      return outcome(
        "failed",
        "assumed",
        "An admin rejected the flagged claims.",
        details
      )
    if (current.some((a) => a.decision === "confirmed"))
      return outcome(
        "passed_with_warnings",
        "assumed",
        "An admin confirmed the flagged claims.",
        details
      )
    return outcome(
      "requires_owner_approval",
      "verified",
      "Text contains terms that may be flagged claims; owner review needed.",
      details
    )
  }
  return outcome(
    "passed",
    "verified",
    "No flagged terms found (keyword screen, not a legal review).",
    {
      screen: "keyword",
      note: "Keyword screen only; it is not a legal review.",
    }
  )
}
