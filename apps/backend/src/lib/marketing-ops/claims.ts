import { createHash } from "node:crypto"
import { MARKETING_RULES_VERSION } from "./types"

/**
 * Creative claim checks (brief deliverable 4). Deterministic, no AI.
 *
 * A creative may only state what the product facts say. Structured claims
 * (`{key, value}`) must name an existing fact with the same value; the free
 * text is scanned for claims nobody can back: reviews, ratings, testimonials
 * (we never invent them, and no review source exists), superlatives,
 * guarantees, health claims, invented scarcity and prices or discounts that no
 * fact supports. Anything flagged `blocker` stops approval.
 *
 * The patterns cover English, German and Dutch (the store languages). They
 * are a floor, not a proof: a human still reviews every creative.
 */

export const CLAIMS_RULE_ID = "creative-claims-v1"

export type FactValue = string | number | boolean
export type ProductFacts = Record<string, FactValue>

export type StructuredClaim = { key: string; value: FactValue }

export type CreativeText = {
  headline: string
  body: string
  claims: StructuredClaim[]
}

export type ClaimFindingCode =
  | "claim_unknown_fact"
  | "claim_mismatch"
  | "review_or_rating_claim"
  | "superlative_claim"
  | "guarantee_claim"
  | "health_claim"
  | "scarcity_claim"
  | "certification_claim"
  | "safety_claim"
  | "performance_claim"
  | "price_claim_unverified"
  | "discount_claim_unverified"

export type ClaimFinding = {
  code: ClaimFindingCode
  severity: "blocker" | "warning"
  field: "headline" | "body" | "claims"
  /** The structured claim key, when the finding is about one. */
  key?: string
}

export type ClaimCheck = {
  rule_id: typeof CLAIMS_RULE_ID
  rule_version: typeof MARKETING_RULES_VERSION
  passed: boolean
  findings: ClaimFinding[]
  facts_hash: string
}

const PATTERNS: { code: ClaimFindingCode; re: RegExp }[] = [
  {
    code: "review_or_rating_claim",
    re: /\b(reviews?|rated|ratings?|stars?|testimonials?|customers? (love|say)|bewertung(en)?|rezension(en)?|kundenstimmen|sterne|beoordeling(en)?|recensie(s)?|sterren)\b|★|☆|\b\d([.,]\d)?\s*\/\s*5\b/i,
  },
  {
    code: "superlative_claim",
    re: /(#\s*1\b|\bnumber one\b|\bbest(seller)?\b|\bcheapest\b|\bworld'?s\b|\bbeste[nrs]?\b|\bgünstigste[nrs]?\b|\bgoedkoopste\b|\bnummer (eins|één|1)\b)/i,
  },
  {
    code: "guarantee_claim",
    re: /\b(guarantee[ds]?|guaranteed|garantie(rt)?|gegarandeerd|money[- ]back)\b/i,
  },
  {
    code: "health_claim",
    re: /\b(cures?|heals?|healing|medical(ly)?|clinically|therap(y|eutic)|heilt|heilend|medizinisch|klinisch|geneest|medisch|klinisch)\b/i,
  },
  {
    code: "scarcity_claim",
    re: /\b(only today|last chance|limited stock|almost sold out|selling fast|nur heute|letzte chance|fast ausverkauft|alleen vandaag|laatste kans|bijna uitverkocht)\b/i,
  },
  {
    // 66: no fabricated certifications. A certificate needs a document a
    // human checks, so the free text never states one by itself.
    code: "certification_claim",
    re: /\b(certified|certification|certificate|approved by|accredited|ce[- ]?mark(ed)?|t[üu]v|iso \d{3,5}|dermatologically tested|organic|zertifiziert|zertifikat|gepr[üu]ft|bio-?zertifiziert|gecertificeerd|certificaat|goedgekeurd|biologisch)\b/i,
  },
  {
    // 66: no unsupported safety claims.
    code: "safety_claim",
    re: /\b(non[- ]?toxic|toxin[- ]free|bpa[- ]free|hypoallergenic|child[- ]safe|100\s?% safe|completely safe|ungiftig|schadstofffrei|kindersicher|hypoallergen|giftvrij|niet[- ]giftig|kindveilig|volkomen veilig)\b/i,
  },
  {
    // 66: no product performance the facts do not state.
    code: "performance_claim",
    re: /\b(proven|scientifically|clinically proven|lasts? (for )?(years|forever)|never breaks|unbreakable|100\s?% effective|bewiesen|wissenschaftlich|unzerbrechlich|bewezen|wetenschappelijk|onbreekbaar)\b/i,
  },
]

const PRICE = /(€\s?\d|\d[\d.,]*\s?(€|eur\b|euro\b))/i
const DISCOUNT =
  /(\d{1,3}\s?%|\b(sale|off|rabatt|korting|reduziert|afgeprijsd)\b)/i

function canonical(facts: ProductFacts): string {
  return JSON.stringify(
    Object.keys(facts)
      .sort()
      .map((k) => [k, facts[k]])
  )
}

export function factsHash(facts: ProductFacts): string {
  return createHash("sha256").update(canonical(facts)).digest("hex")
}

export function checkCreative(
  creative: CreativeText,
  facts: ProductFacts
): ClaimCheck {
  const findings: ClaimFinding[] = []
  for (const c of creative.claims) {
    if (!Object.prototype.hasOwnProperty.call(facts, c.key)) {
      findings.push({
        code: "claim_unknown_fact",
        severity: "blocker",
        field: "claims",
        key: c.key,
      })
    } else if (facts[c.key] !== c.value) {
      findings.push({
        code: "claim_mismatch",
        severity: "blocker",
        field: "claims",
        key: c.key,
      })
    }
  }
  const priceBacked = creative.claims.some(
    (c) => c.key === "price_minor" && facts.price_minor === c.value
  )
  const discountBacked = creative.claims.some(
    (c) => c.key === "discount_bp" && facts.discount_bp === c.value
  )
  for (const field of ["headline", "body"] as const) {
    const text = creative[field]
    for (const p of PATTERNS) {
      if (p.re.test(text)) {
        findings.push({ code: p.code, severity: "blocker", field })
      }
    }
    if (PRICE.test(text) && !priceBacked) {
      findings.push({
        code: "price_claim_unverified",
        severity: "blocker",
        field,
      })
    }
    if (DISCOUNT.test(text) && !discountBacked) {
      findings.push({
        code: "discount_claim_unverified",
        severity: "blocker",
        field,
      })
    }
  }
  return {
    rule_id: CLAIMS_RULE_ID,
    rule_version: MARKETING_RULES_VERSION,
    passed: !findings.some((f) => f.severity === "blocker"),
    findings,
    facts_hash: factsHash(facts),
  }
}
