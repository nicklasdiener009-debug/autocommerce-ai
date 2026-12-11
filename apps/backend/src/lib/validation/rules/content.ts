import { LOCALES, type Locale, type VariantInput } from "../types"
import { screenClaims } from "./claims"
import {
  blocked,
  cmp,
  currentDecision,
  isBlank,
  outcome,
  prepareText,
  sorted,
  stripInvisible,
  TEXT_MAX_CHARS,
  type Rule,
} from "./helpers"
import { textFindings } from "./text-screen"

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
  const untranslated = sorted(
    i.untranslated.map((u) => `${u.locale}.${u.field}`)
  )
  if (i.untranslated.some((u) => !MAY_STAY_UNTRANSLATED.test(u.field)))
    return blocked("A customer would read a text in another language.", {
      untranslated,
    })
  // "XL" or "Beige" is the same word in both languages; a person decides.
  if (untranslated.length > 0)
    return outcome(
      "passed_with_warnings",
      "verified",
      "An option value or variant title has no translation.",
      { untranslated }
    )
  return outcome(
    "passed",
    "verified",
    "Every text a customer sees is present in de-DE and nl-NL."
  )
}

/** Option values and variant titles: often sizes, codes or shared words. */
const MAY_STAY_UNTRANSLATED = /^(?:option\..+\.value\..+|variant\..+\.title)$/

/** Option text as a shopper sees it, for comparing. */
const normKey = (s: string) =>
  stripInvisible(s).normalize("NFC").trim().toLowerCase()

/** IDs of variants that share their whole option combination with another. */
function sameCombination(
  variants: readonly VariantInput[],
  optionsOf: (v: VariantInput) => Record<string, string>
): string[] {
  const combos = new Map<string, string[]>()
  for (const v of variants) {
    const key = JSON.stringify(
      Object.entries(optionsOf(v))
        .map(([k, val]) => [normKey(k), normKey(val ?? "")])
        .sort(([a], [b]) => cmp(a, b))
    )
    combos.set(key, [...(combos.get(key) ?? []), v.id])
  }
  return [...combos.values()].filter((l) => l.length > 1).flat()
}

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
    .filter((v) => Object.entries(v.options).flat().some(isBlank))
    .map((v) => v.id)
  // Also per locale: the shop selects a variant by the text it shows, so two
  // variants that read the same in one language cannot both be bought.
  const duplicates = sorted([
    ...new Set([
      ...sameCombination(withOptions, (v) => v.options),
      ...LOCALES.flatMap((l) =>
        sameCombination(withOptions, (v) => v.shown_options[l])
      ),
    ]),
  ])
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

type Field = { locale: Locale; field: string; text: string }
type Texts = {
  /** Prepared text of every field a customer sees, for rows that exist. */
  fields: Field[]
  /** `locale.field` of texts over `TEXT_MAX_CHARS`; not screened. */
  tooLong: string[]
}

function texts(i: Parameters<Rule>[0]): Texts {
  const all: Field[] = [...i.other_texts]
  for (const locale of LOCALES) {
    for (const field of FIELDS) {
      const text = i.content[locale]?.[field]
      if (text) all.push({ locale, field, text })
    }
  }
  const out: Texts = { fields: [], tooLong: [] }
  for (const { locale, field, text } of all) {
    const p = prepareText(text)
    if (p === null) out.tooLong.push(`${locale}.${field}`)
    else out.fields.push({ locale, field, text: p })
  }
  return out
}

const missingRows = (i: Parameters<Rule>[0]): Locale[] =>
  LOCALES.filter((l) => !i.content[l])

export const contentCleanText: Rule = (i) => {
  const { fields, tooLong } = texts(i)
  // Findings carry the kind only, never the matched text (contact details).
  const findings = fields.flatMap(({ locale, field, text }) =>
    textFindings(text).map((kind) => ({ field: `${locale}.${field}`, kind }))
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
  const matches = fields.flatMap(({ locale, field, text }) =>
    screenClaims(text).map((m) => ({ locale, field, ...m }))
  )
  const key = (m: (typeof matches)[number]) =>
    `${m.locale}.${m.field}.${m.group}.${m.term}`
  matches.sort((a, b) => cmp(key(a), key(b)))
  const missing = missingRows(i)
  // An admin decision counts only for the exact content it was made on.
  const decision = currentDecision(i, "claims")?.decision
  const details = { screen: "keyword", matches }
  // A rejection stands even when no term was flagged or text is unscreened.
  if (decision === "rejected")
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
    if (decision === "confirmed")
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
