import { prepareText } from "./helpers"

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
      "klinisch getest*",
      // Bare "verlicht" and "voorkomt" are everyday words: phrases only.
      "verlicht pijn",
      "verlicht klachten",
      "verlicht symptomen",
      "voorkomt ziekte*",
      "voorkomt kanker",
      "ontgift*",
      "pijnstillend*",
      "pijnverlichtend*",
      "ontstekingsremmend*",
      "antibacteri*",
      "geneeskrachtig*",
      "tegen kanker",
    ],
    certification: [
      "gecertificeerd*",
      "gekeurd*",
      "goedgekeurd*",
      "gediplomeerd*",
    ],
    guarantee: [
      "gegarandeerd*",
      "garandeer*",
      "garanderen",
      "garanti*",
      "geld terug",
    ],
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
      "klimaatneutra*",
      "co2-neutra*",
      "plasticvrij*",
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
      "klinisch getestet*",
      "klinisch bewiesen",
      "lindert",
      "entzündungshemmend*",
      "antibakteriell*",
      "schmerzstillend*",
      "schmerzlindernd*",
      "heilkräftig*",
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
    guarantee: ["garanti*", "geld-zurück"],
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
      "anti-inflammatory",
      "antibacterial",
      "antimicrobial",
      "pain relief",
    ],
    certification: ["certified", "certification", "approved by", "tested by"],
    guarantee: ["guarantee*", "money-back", "money back"],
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

/**
 * Everyday phrases that contain a flagged word but make no claim: "am
 * besten" (best to, as in "am besten von Hand waschen") and "het best"
 * ("het best te combineren"). They are blanked before matching.
 */
const BENIGN = /(?<![\p{L}\p{N}])(?:am besten|het best)(?![\p{L}\p{N}])/giu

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
  const prepared = prepareText(text)
  // Over-long text is the caller's to refuse (`blocked`), never scanned here.
  if (prepared === null) return []
  const t = prepared.replace(BENIGN, " ")
  return COMPILED.filter((c) => c.re.test(t)).map(
    ({ term, group, language }) => ({ term, group, language })
  )
}
