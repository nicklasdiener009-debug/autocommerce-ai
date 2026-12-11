import { MedusaError } from "@medusajs/framework/utils"
import {
  finding,
  type Finding,
  type FindingSubject,
  type SeoLocale,
} from "./types"

/**
 * Duplicate content detection by word shingles (section 8.2).
 *
 * Method: text is lower-cased, NFKC-normalised and split into words of
 * letters and digits; a shingle is a run of `SHINGLE_SIZE` consecutive words.
 * Similarity is the Jaccard index of the two shingle sets, in basis points
 * (integer, floor). Only texts of the same locale are compared.
 *
 * Thresholds:
 * - >= 8000 bp (80 %): `content_duplicate` (warning).
 * - >= 5000 bp (50 %): `content_near_duplicate` (info).
 * - fewer than `MIN_WORDS` words: `content_thin` (warning) and not compared,
 *   because a few shared words make short texts look identical.
 * Exact copies (after normalisation) are always duplicates.
 */
export const SHINGLE_SIZE = 3
export const MIN_WORDS = 15
export const DUPLICATE_THRESHOLD_BP = 8000
export const NEAR_DUPLICATE_THRESHOLD_BP = 5000
/** Pairwise comparison is quadratic; inputs above this many texts per locale are refused. */
export const MAX_TEXTS_PER_LOCALE = 5000

export type ContentText = {
  subject: FindingSubject
  locale: SeoLocale
  text: string
}

export function tokenize(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

export function shingles(
  words: readonly string[],
  size = SHINGLE_SIZE
): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i + size <= words.length; i++) {
    out.add(words.slice(i, i + size).join(" "))
  }
  return out
}

/** Jaccard similarity of two sets, in integer basis points (floor). Two empty sets are 0. */
export function similarityBp(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): number {
  if (a.size === 0 && b.size === 0) {
    return 0
  }
  let inter = 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  for (const s of small) {
    if (large.has(s)) {
      inter += 1
    }
  }
  const union = a.size + b.size - inter
  return Math.floor((inter * 10000) / union)
}

export function checkDuplicates(texts: readonly ContentText[]): Finding[] {
  const out: Finding[] = []
  const byLocale = new Map<
    SeoLocale,
    { t: ContentText; words: string[]; set: Set<string> }[]
  >()
  for (const t of texts) {
    const words = tokenize(t.text)
    if (words.length < MIN_WORDS) {
      out.push(
        finding(
          "content_thin",
          "warning",
          t.subject,
          `Text has ${words.length} words.`,
          t.locale,
          { words: words.length, min: MIN_WORDS }
        )
      )
      continue
    }
    const list = byLocale.get(t.locale) ?? []
    list.push({ t, words, set: shingles(words) })
    byLocale.set(t.locale, list)
  }
  for (const [locale, list] of byLocale) {
    if (list.length > MAX_TEXTS_PER_LOCALE) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `too_many_texts: ${list.length} > ${MAX_TEXTS_PER_LOCALE} for ${locale}`
      )
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]
        const b = list[j]
        const exact = a.words.join(" ") === b.words.join(" ")
        const bp = exact ? 10000 : similarityBp(a.set, b.set)
        const code =
          bp >= DUPLICATE_THRESHOLD_BP
            ? "content_duplicate"
            : bp >= NEAR_DUPLICATE_THRESHOLD_BP
              ? "content_near_duplicate"
              : null
        if (!code) {
          continue
        }
        const severity = code === "content_duplicate" ? "warning" : "info"
        out.push(
          finding(
            code,
            severity,
            a.t.subject,
            `Text is ${bp / 100} % similar to ${b.t.subject.id}.`,
            locale,
            { other: b.t.subject.id, similarity_bp: bp }
          ),
          finding(
            code,
            severity,
            b.t.subject,
            `Text is ${bp / 100} % similar to ${a.t.subject.id}.`,
            locale,
            { other: a.t.subject.id, similarity_bp: bp }
          )
        )
      }
    }
  }
  return out
}
