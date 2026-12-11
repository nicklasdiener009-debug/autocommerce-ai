import {
  SEO_LOCALES,
  charLength,
  finding,
  normaliseText,
  type Finding,
  type FindingSubject,
  type SeoLocale,
} from "./types"

/**
 * Metadata checks per locale (section 8.2): presence and length of title and
 * description, title analysis, description quality, localised completeness
 * and duplicate titles across subjects.
 *
 * Thresholds, in code points after collapsing whitespace. They follow common
 * search-result display widths; they are guidance, so length findings are
 * warnings and only absence is an error.
 */
export const METADATA_RULES = {
  title_min: 30,
  title_max: 60,
  description_min: 70,
  description_max: 160,
  /** A word (4+ letters) repeated this often in a title is keyword stuffing. */
  title_repeat_max: 2,
  /** Share of upper-case letters above which a title counts as shouting. */
  caps_ratio_bp: 7000,
  caps_min_letters: 8,
} as const

const PLACEHOLDER =
  /lorem ipsum|\btodo\b|\btbd\b|\{\{|\}\}|\[placeholder\]|untitled/i

export type LocaleMetadata = {
  title?: string | null
  description?: string | null
}

export type MetadataSubject = {
  subject: FindingSubject
  /** Locales this subject must carry, e.g. the store's languages. */
  required_locales: readonly SeoLocale[]
  locales: Partial<Record<SeoLocale, LocaleMetadata>>
}

export type LocaleCompleteness = {
  locale: SeoLocale
  required: boolean
  title: boolean
  description: boolean
  complete: boolean
}

export type CompletenessReport = {
  subject: FindingSubject
  locales: LocaleCompleteness[]
  /** Required locales complete, in basis points of required locales (10000 when none are required). */
  completeness_bp: number
}

function words(text: string): string[] {
  return text
    .toLocaleLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

export function checkTitle(
  subject: FindingSubject,
  locale: SeoLocale,
  raw: string | null | undefined
): Finding[] {
  const title = normaliseText(raw)
  const out: Finding[] = []
  if (!title) {
    return [
      finding("title_missing", "error", subject, "Title is missing.", locale),
    ]
  }
  const len = charLength(title)
  if (len < METADATA_RULES.title_min) {
    out.push(
      finding(
        "title_too_short",
        "warning",
        subject,
        `Title has ${len} characters.`,
        locale,
        { length: len, min: METADATA_RULES.title_min }
      )
    )
  }
  if (len > METADATA_RULES.title_max) {
    out.push(
      finding(
        "title_too_long",
        "warning",
        subject,
        `Title has ${len} characters.`,
        locale,
        { length: len, max: METADATA_RULES.title_max }
      )
    )
  }
  if (PLACEHOLDER.test(title)) {
    out.push(
      finding(
        "title_placeholder",
        "error",
        subject,
        "Title contains placeholder text.",
        locale
      )
    )
  }
  const letters = Array.from(title).filter((c) => /\p{L}/u.test(c))
  const upper = letters.filter(
    (c) => c === c.toLocaleUpperCase() && c !== c.toLocaleLowerCase()
  )
  if (
    letters.length >= METADATA_RULES.caps_min_letters &&
    (upper.length * 10000) / letters.length > METADATA_RULES.caps_ratio_bp
  ) {
    out.push(
      finding(
        "title_all_caps",
        "warning",
        subject,
        "Title is mostly upper case.",
        locale
      )
    )
  }
  const counts = new Map<string, number>()
  for (const w of words(title)) {
    if (w.length >= 4) {
      counts.set(w, (counts.get(w) ?? 0) + 1)
    }
  }
  const stuffed = [...counts.entries()]
    .filter(([, n]) => n > METADATA_RULES.title_repeat_max)
    .map(([w]) => w)
  if (stuffed.length) {
    out.push(
      finding(
        "title_keyword_stuffing",
        "warning",
        subject,
        "A word repeats too often in the title.",
        locale,
        { word: stuffed.sort()[0] }
      )
    )
  }
  return out
}

export function checkDescription(
  subject: FindingSubject,
  locale: SeoLocale,
  raw: string | null | undefined,
  title: string | null | undefined
): Finding[] {
  const description = normaliseText(raw)
  if (!description) {
    return [
      finding(
        "description_missing",
        "error",
        subject,
        "Meta description is missing.",
        locale
      ),
    ]
  }
  const out: Finding[] = []
  const len = charLength(description)
  if (len < METADATA_RULES.description_min) {
    out.push(
      finding(
        "description_too_short",
        "warning",
        subject,
        `Description has ${len} characters.`,
        locale,
        { length: len, min: METADATA_RULES.description_min }
      )
    )
  }
  if (len > METADATA_RULES.description_max) {
    out.push(
      finding(
        "description_too_long",
        "warning",
        subject,
        `Description has ${len} characters.`,
        locale,
        { length: len, max: METADATA_RULES.description_max }
      )
    )
  }
  if (PLACEHOLDER.test(description)) {
    out.push(
      finding(
        "description_placeholder",
        "error",
        subject,
        "Description contains placeholder text.",
        locale
      )
    )
  }
  if (
    normaliseText(title).toLocaleLowerCase() === description.toLocaleLowerCase()
  ) {
    out.push(
      finding(
        "description_same_as_title",
        "warning",
        subject,
        "Description repeats the title.",
        locale
      )
    )
  }
  return out
}

export function completeness(s: MetadataSubject): CompletenessReport {
  const locales = SEO_LOCALES.map((locale): LocaleCompleteness => {
    const m = s.locales[locale]
    const title = !!normaliseText(m?.title)
    const description = !!normaliseText(m?.description)
    return {
      locale,
      required: s.required_locales.includes(locale),
      title,
      description,
      complete: title && description,
    }
  })
  const required = locales.filter((l) => l.required)
  const done = required.filter((l) => l.complete).length
  return {
    subject: s.subject,
    locales,
    completeness_bp:
      required.length === 0
        ? 10000
        : Math.floor((done * 10000) / required.length),
  }
}

/** All metadata findings for a set of subjects (products or pages). */
export function checkMetadata(subjects: readonly MetadataSubject[]): Finding[] {
  const out: Finding[] = []
  const titles = new Map<string, FindingSubject[]>() // locale|title -> subjects
  for (const s of subjects) {
    for (const locale of SEO_LOCALES) {
      const m = s.locales[locale]
      const required = s.required_locales.includes(locale)
      if (!m) {
        if (required) {
          out.push(
            finding(
              "locale_missing",
              "error",
              s.subject,
              `No metadata for required locale ${locale}.`,
              locale
            )
          )
        }
        continue
      }
      out.push(
        ...checkTitle(s.subject, locale, m.title),
        ...checkDescription(s.subject, locale, m.description, m.title)
      )
      const t = normaliseText(m.title).toLocaleLowerCase()
      if (t) {
        const key = `${locale}|${t}`
        titles.set(key, [...(titles.get(key) ?? []), s.subject])
      }
    }
    // The same title in two locales usually means an untranslated copy.
    const present = SEO_LOCALES.filter((l) =>
      normaliseText(s.locales[l]?.title)
    )
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const a = normaliseText(
          s.locales[present[i]]?.title
        ).toLocaleLowerCase()
        const b = normaliseText(
          s.locales[present[j]]?.title
        ).toLocaleLowerCase()
        if (a === b) {
          out.push(
            finding(
              "locale_untranslated",
              "warning",
              s.subject,
              `Title is identical in ${present[i]} and ${present[j]}.`,
              present[j],
              { same_as: present[i] }
            )
          )
        }
      }
    }
  }
  for (const [key, group] of titles) {
    if (group.length > 1) {
      const locale = key.split("|")[0] as SeoLocale
      for (const subject of group) {
        out.push(
          finding(
            "title_duplicate",
            "warning",
            subject,
            "Another subject has the same title.",
            locale,
            {
              others: group
                .filter((g) => g !== subject)
                .map((g) => g.id)
                .sort()
                .join(","),
            }
          )
        )
      }
    }
  }
  return out
}
