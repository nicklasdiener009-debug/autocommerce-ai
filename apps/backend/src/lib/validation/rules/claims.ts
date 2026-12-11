/**
 * Flagged-claim keyword list for `content.claims` (product-lifecycle.md
 * section 7.1; plan risk: keyword screening misses things). It supports the
 * admin's stage 9 decision and is not a legal review. Change it by editing
 * this list only; a changed list is a new rule version.
 *
 * Matching: whole words, case-insensitive, Unicode-aware (NFC text). A term
 * may contain spaces (any whitespace matches) and may end in `*`, which
 * accepts further letters ("zertifizier*" matches "zertifizierte"). Use `*`
 * only on stems that cannot start an unrelated word.
 */

export const CLAIM_GROUPS = [
  "health",
  "certification",
  "guarantee",
  "superlative",
  "environmental",
] as const
export type ClaimGroup = (typeof CLAIM_GROUPS)[number]
export const CLAIM_LANGUAGES = ["nl", "de", "en"] as const
export type ClaimLanguage = (typeof CLAIM_LANGUAGES)[number]

export const CLAIM_TERMS: Record<
  ClaimLanguage,
  Record<ClaimGroup, readonly string[]>
> = {
  nl: {
    // Health or medical effect.
    health: [
      "geneest",
      "genezend*",
      "genezing",
      "medisch*",
      "therapeutisch*",
      "klinisch bewezen",
      "klinisch getest",
      "verlicht",
      "voorkomt",
      "ontgift*",
      "tegen kanker",
    ],
    certification: [
      "gecertificeerd*",
      "gekeurd",
      "goedgekeurd",
      "gediplomeerd",
    ],
    guarantee: ["gegarandeerd*", "garantie", "geld terug"],
    superlative: [
      "beste",
      "nummer 1",
      "nummer één",
      "nummer een",
      "marktleider",
      "testwinnaar",
      "onovertroffen",
      "#1",
    ],
    environmental: [
      "milieuvriendelijk*",
      "duurzaam",
      "duurzame*",
      "biologisch afbreekbaar*",
      "klimaatneutraal",
      "co2-neutraal",
      "plasticvrij",
      "ecovriendelijk*",
      "eco-vriendelijk*",
      "eco",
      "gerecycled*",
    ],
  },
  de: {
    health: [
      "heilt",
      "heilend*",
      "heilung",
      "medizinisch*",
      "therapeutisch*",
      "klinisch getestet",
      "klinisch bewiesen",
      "lindert",
      "vorbeugend*",
      "entgiftet",
      "entgiftend*",
      "gegen krebs",
    ],
    certification: [
      "zertifiziert*",
      "geprüft*",
      "tüv-geprüft*",
      "amtlich anerkannt*",
    ],
    guarantee: ["garantiert*", "garantie", "geld-zurück"],
    superlative: [
      "beste",
      "bester",
      "bestes",
      "besten",
      "bestem",
      "nummer 1",
      "nummer eins",
      "marktführer",
      "testsieger",
      "unübertroffen*",
      "#1",
    ],
    environmental: [
      "umweltfreundlich*",
      "nachhaltig*",
      "biologisch abbaubar*",
      "klimaneutral*",
      "co2-neutral*",
      "plastikfrei*",
      "ökologisch*",
      "öko",
      "recycelt*",
    ],
  },
  en: {
    health: [
      "cure",
      "cures",
      "cured",
      "heals",
      "healing",
      "medical*",
      "therapeutic*",
      "clinically proven",
      "clinically tested",
      "relieves",
      "prevents",
      "detox*",
      "anti-cancer",
    ],
    certification: ["certified", "certification", "approved by", "tested by"],
    guarantee: [
      "guarantee",
      "guarantees",
      "guaranteed",
      "money-back",
      "money back",
    ],
    superlative: [
      "best",
      "number one",
      "number 1",
      "no. 1",
      "market leader",
      "unbeatable",
      "world's best",
      "#1",
    ],
    environmental: [
      "eco-friendly",
      "environmentally friendly",
      "sustainable",
      "biodegradable",
      "carbon neutral",
      "climate neutral",
      "plastic-free",
      "recycled",
      "eco",
    ],
  },
}

export type ClaimMatch = {
  term: string
  group: ClaimGroup
  /** Language of the keyword list the term comes from. */
  language: ClaimLanguage
}

const NOT_WORD = "[\\p{L}\\p{N}]"

function compile(term: string): RegExp {
  const wildcard = term.endsWith("*")
  const body = (wildcard ? term.slice(0, -1) : term)
    .normalize("NFC")
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/ /g, "\\s+")
  return new RegExp(
    `(?<!${NOT_WORD})${body}${wildcard ? "\\p{L}*" : ""}(?!${NOT_WORD})`,
    "iu"
  )
}

const COMPILED = CLAIM_LANGUAGES.flatMap((language) =>
  CLAIM_GROUPS.flatMap((group) =>
    CLAIM_TERMS[language][group].map((term) => ({
      term,
      group,
      language,
      re: compile(term),
    }))
  )
)

/** Every listed term found in `text`, in list order. */
export function screenClaims(text: string): ClaimMatch[] {
  const t = text.normalize("NFC")
  return COMPILED.filter((c) => c.re.test(t)).map(
    ({ term, group, language }) => ({ term, group, language })
  )
}
