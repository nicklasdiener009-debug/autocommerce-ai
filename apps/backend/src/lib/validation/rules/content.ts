import { LOCALES, type Locale } from "../types"
import { screenClaims } from "./claims"
import {
  blocked,
  cmp,
  isBlank,
  outcome,
  prepareText,
  sorted,
  TEXT_MAX_CHARS,
  type Rule,
} from "./helpers"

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
  // A variant without options cannot be told apart: missing evidence.
  const noOptions = i.variants
    .filter((v) => Object.keys(v.options).length === 0)
    .map((v) => v.id)
  const withOptions = i.variants.filter(
    (v) => Object.keys(v.options).length > 0
  )
  const titleSets = withOptions.map((v) =>
    JSON.stringify(Object.keys(v.options).map(normKey).sort())
  )
  const sameTitles = new Set(titleSets).size <= 1
  const blank = withOptions
    .filter((v) => Object.values(v.options).some(isBlank))
    .map((v) => v.id)
  const combos = new Map<string, string[]>()
  for (const v of withOptions) {
    const key = JSON.stringify(
      Object.entries(v.options)
        .map(([k, val]) => [normKey(k), normKey(val ?? "")])
        .sort(([a], [b]) => cmp(a, b))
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
        variants_without_options: sorted(noOptions),
      }
    )
  if (noOptions.length > 0)
    return blocked("A variant has no options.", {
      variants_without_options: sorted(noOptions),
    })
  return outcome(
    "passed",
    "verified",
    "Variant options are complete and unique.",
    { variants: i.variants.length }
  )
}

/**
 * Text patterns for `content.clean_text`. Every pattern is linear in the text
 * (no nested quantifiers over the same characters, anchored starts) and the
 * text is capped at `TEXT_MAX_CHARS` before any of them runs.
 */

/** `<` followed by a letter, `/`, `!` or `?` opens markup, closed or not. */
const HTML_TAG = /<[a-z!?]|<\/[a-z]/i

/** Domain part after `@`: label, then one or more `.label`. */
const EMAIL_DOMAIN = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u
const EMAIL_LOCAL_CHAR = /[\p{L}\p{N}._%+-]/u

function hasEmail(text: string): boolean {
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at === 0 || !EMAIL_LOCAL_CHAR.test(text[at - 1])) continue
    if (EMAIL_DOMAIN.test(text.slice(at + 1, at + 257))) return true
  }
  return false
}

const URL_MARKER = /:\/\/|(?<![\p{L}\p{N}])(?:www\.|mailto:|javascript:)/iu
/**
 * A bare domain ("wa.me/1", "beispiel.fr"). The top level domain must be
 * lower case, so a missing space after a full stop ("keramiek.De mok",
 * "Look.At home") is not a link. Two-letter lower case endings plus the
 * generic ones below count.
 */
const BARE_DOMAIN =
  /(?<![\p{L}\p{N}@._-])[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.(?:[a-z]{2}|com|net|org|info|biz|shop|store|online|site|app|dev|xyz|link)(?![\p{L}\p{N}-])/u

/** Digit groups, optionally with a leading `+`. */
const DIGIT_GROUP = /\+?\d+/g
/** Between two groups of one number: one separator, or a closing bracket. */
const GROUP_GAP = /^(?:[ \u00a0.\-\u2013\u2014/]|\) ?| \()$/
/** Identifier labels: a number right after one is not a phone number. */
const ID_LABEL =
  /(?<![\p{L}])(?:artikelnummer|artikelnr|art\.?[\s-]*nr|bestellnummer|modellnummer|produktnummer|productnummer|ean|gtin|upc|isbn|sku|mpn)\.?\s*[:#]?\s*$/iu

const PHONE_MIN_DIGITS = 9
const PHONE_MAX_DIGITS = 15

/**
 * A phone number is a chain of digit groups that starts with `+` or `0`, has
 * 9 to 15 digits and no one-digit group after the first. Size ranges
 * ("0-3 3-6"), dates ("01.01.2026 - 31.12."), quantities, dimensions and
 * standards do not qualify; a number straight after an identifier label
 * ("EAN", "Artikelnummer") is an article number, not a phone number.
 */
function hasPhone(text: string): boolean {
  const groups = [...text.matchAll(DIGIT_GROUP)].map((m) => ({
    start: m.index as number,
    end: (m.index as number) + m[0].length,
    digits: m[0].replace("+", "").length,
    lead: m[0][0],
  }))
  for (let i = 0; i < groups.length; i++) {
    const first = groups[i]
    if (first.lead !== "+" && first.lead !== "0") continue
    let digits = first.digits
    for (let j = i + 1; j < groups.length; j++) {
      const g = groups[j]
      const gap = text.slice(groups[j - 1].end, g.start)
      if (!GROUP_GAP.test(gap) || g.digits < 2) break
      if (digits + g.digits > PHONE_MAX_DIGITS) break
      digits += g.digits
    }
    if (digits < PHONE_MIN_DIGITS || digits > PHONE_MAX_DIGITS) continue
    if (ID_LABEL.test(text.slice(Math.max(0, first.start - 30), first.start)))
      continue
    return true
  }
  return false
}

function textFindings(text: string): string[] {
  const kinds: string[] = []
  if (HTML_TAG.test(text)) kinds.push("html")
  if (hasEmail(text)) kinds.push("email")
  if (hasPhone(text)) kinds.push("phone")
  if (URL_MARKER.test(text) || BARE_DOMAIN.test(text)) kinds.push("url")
  return kinds
}

type Texts = {
  /** `[locale.field, prepared text]` for rows that exist. */
  fields: [string, string][]
  /** Fields over `TEXT_MAX_CHARS`; their patterns were not run. */
  tooLong: string[]
}

function texts(i: Parameters<Rule>[0]): Texts {
  const out: Texts = { fields: [], tooLong: [] }
  for (const locale of LOCALES) {
    const row = i.content[locale]
    if (!row) continue
    for (const f of FIELDS) {
      const t = row[f]
      if (!t) continue
      const p = prepareText(t)
      if (p === null) out.tooLong.push(`${locale}.${f}`)
      else out.fields.push([`${locale}.${f}`, p])
    }
  }
  return out
}

const missingRows = (i: Parameters<Rule>[0]): Locale[] =>
  LOCALES.filter((l) => !i.content[l])

export const contentCleanText: Rule = (i) => {
  const { fields, tooLong } = texts(i)
  // Findings carry the kind only, never the matched text (contact details).
  const findings = fields.flatMap(([field, text]) =>
    textFindings(text).map((kind) => ({ field, kind }))
  )
  findings.sort((a, b) => cmp(a.field + a.kind, b.field + b.kind))
  if (findings.length > 0)
    return outcome(
      "failed",
      "verified",
      "Text contains HTML, contact details or links.",
      { findings, too_long: sorted(tooLong) }
    )
  if (tooLong.length > 0)
    return blocked("Text is too long to screen.", {
      too_long: sorted(tooLong),
      max_chars: TEXT_MAX_CHARS,
    })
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
  const { fields, tooLong } = texts(i)
  const matches = fields.flatMap(([field, text]) => {
    const [locale, name] = field.split(".")
    return screenClaims(text).map((m) => ({ locale, field: name, ...m }))
  })
  const key = (m: (typeof matches)[number]) =>
    `${m.locale}.${m.field}.${m.group}.${m.term}`
  matches.sort((a, b) => cmp(key(a), key(b)))
  const missing = missingRows(i)
  // An admin decision counts only for the exact content it was made on.
  const current = i.attestations.filter(
    (a) => a.kind === "claims" && a.catalogue_hash === i.catalogue_hash
  )
  const details = { screen: "keyword", matches }
  // A rejection stands even when no term was flagged or text is unscreened.
  if (current.some((a) => a.decision === "rejected"))
    return outcome(
      "failed",
      "assumed",
      "An admin rejected the claims in the text.",
      { ...details, missing_rows: missing, too_long: sorted(tooLong) }
    )
  // An unscreened locale or field could hide a claim, so this stays blocked
  // even when the rest has matches (removing evidence never improves a status).
  if (missing.length > 0)
    return blocked("A locale has no stored content to screen.", {
      missing_rows: missing,
      too_long: sorted(tooLong),
      matches,
    })
  if (tooLong.length > 0)
    return blocked("Text is too long to screen.", {
      too_long: sorted(tooLong),
      max_chars: TEXT_MAX_CHARS,
      matches,
    })
  if (matches.length > 0) {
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
