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
 * only on stems that cannot start an unrelated word. A `*` before a word
 * accepts letters in front ("*pijn" matches "rugpijn") and " … " accepts up to
 * three words in between ("verlicht … *pijn" matches "verlicht de pijn").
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
      "verlicht … *pijn",
      "verlicht … *klacht*",
      "verlicht … symptom*",
      "verlicht … *kramp*",
      "verlicht … *ontsteking*",
      "verlicht … jeuk",
      "voorkomt … *ziekte*",
      "voorkomt … *kanker",
      "voorkomt … *pijn",
      "voorkomt … *klacht*",
      "voorkomt … *griep*",
      "voorkomt … *infectie*",
      "voorkomt … *ontsteking*",
      "voorkomt … verkoudheid*",
      "voorkomt … allergie*",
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
  const body = term
    .normalize("NFC")
    .replace(/[.+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/\*/g, "\\p{L}*")
    .replace(/ … /g, "\\s+(?:[\\p{L}\\p{N}'’-]+\\s+){0,3}")
    .replace(/ /g, "\\s+")
  return new RegExp(`(?<!${NOT_WORD})${body}(?!${NOT_WORD})`, "iu")
}

/**
 * "Am besten" and "het best" are superlatives ("am besten bewertet") except
 * before ordinary care or use words ("am besten von Hand waschen"). Only then
 * they are blanked before matching: up to six filler words, then a care or use
 * word. "Best.nr" is an abbreviation.
 */
const DE_FILLER =
  "von|per|mit|in|im|bei|ohne|nur|bis|zu|vor|nach|auf|der|dem|den|die|das|einem|einer|einen|eine|ein|sie|es|und|oder|ersten|jedem|jeder|milder|mildem|weichen|weichem|feuchten|feuchtem|trockenen|trockenem|warmem|kaltem|lauwarmem|heißem|klarem|etwas|erst|immer|gleich|\\d+(?:-\\d+)?"
const DE_CARE =
  "hand|handwäsche|wasser|seife|spülmittel|tuch|schwamm|bürste|spülmaschine|geschirrspüler|waschmaschine|mikrowelle|backofen|kühlschrank|schrank|schongang|gebrauch|benutzung|verwendung|grad|°c|kalt|warm|lauwarm|heiß|kühl|gekühlt|trocken|feucht|dunkel|sofort|direkt|täglich|separat|getrennt|aufrecht|stehend|liegend|waschen|abwaschen|spülen|ausspülen|vorspülen|reinigen|säubern|trocknen|abtrocknen|aufbewahren|lagern|kombinieren|verwenden|benutzen|nutzen|servieren|genießen|abwischen|wischen|polieren|pflegen|einweichen|entkalken|aufstellen|aufhängen|gewaschen|gereinigt|gelagert|aufbewahrt|kombiniert|serviert|verwendet"
const NL_FILLER =
  "te|met|de|het|een|in|op|bij|zonder|alleen|na|voor|elk|elke|warm|lauw|koud|zachte|vochtige|droge|milde|schone|beetje|wat|en|of|eerst|\\d+(?:-\\d+)?"
const NL_CARE =
  "hand|handwas|water|zeep|afwasmiddel|doek|spons|borstel|vaatwasser|vaatwasmachine|wasmachine|magnetron|oven|koelkast|kast|gebruik|graden|°c|droog|koel|koud|gekoeld|warm|lauwwarm|donker|meteen|direct|dagelijks|rechtop|apart|wassen|afwassen|reinigen|schoonmaken|drogen|afdrogen|bewaren|opbergen|combineren|gebruiken|serveren|afnemen|poetsen|onderhouden|weken|ontkalken|ophangen|neerzetten|gewassen|gereinigd|bewaard|gecombineerd|geserveerd"
const BENIGN = new RegExp(
  `(?<!${NOT_WORD})(?:` +
    [
      `am\\s+besten(?=\\s+(?:(?:${DE_FILLER})\\s+){0,6}(?:${DE_CARE})(?!${NOT_WORD}))`,
      "pass(?:t|en)\\s+am\\s+besten(?=\\s+zu\\s)",
      `het\\s+best(?=\\s+(?:(?:${NL_FILLER})\\s+){0,6}(?:${NL_CARE})(?!${NOT_WORD}))`,
      "past\\s+het\\s+best(?=\\s+bij\\s)",
      "best\\.\\s?-?(?=nr)",
    ].join("|") +
    ")",
  "giu"
)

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
