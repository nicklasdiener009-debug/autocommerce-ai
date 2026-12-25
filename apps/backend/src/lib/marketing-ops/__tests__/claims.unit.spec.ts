import { checkCreative, factsHash } from "../claims"

const facts = {
  title: "Linen tote",
  material: "linen",
  origin_country: "pt",
  price_minor: 2495,
}
const creative = (
  headline: string,
  body = "A tote bag.",
  claims: { key: string; value: string | number | boolean }[] = []
) => ({
  headline,
  body,
  claims,
})
const codes = (
  headline: string,
  body?: string,
  claims?: { key: string; value: string | number | boolean }[]
) =>
  checkCreative(creative(headline, body, claims), facts).findings.map(
    (f) => f.code
  )

describe("creative claim checks", () => {
  it("passes plain copy whose structured claims match the facts", () => {
    const r = checkCreative(
      creative("Linen tote", "Made in Portugal.", [
        { key: "material", value: "linen" },
      ]),
      facts
    )
    expect(r).toMatchObject({
      passed: true,
      findings: [],
      rule_id: "creative-claims-v1",
      facts_hash: factsHash(facts),
    })
  })

  it("blocks claims about facts that do not exist or differ", () => {
    expect(
      codes("Tote", undefined, [{ key: "waterproof", value: true }])
    ).toEqual(["claim_unknown_fact"])
    expect(
      codes("Tote", undefined, [{ key: "material", value: "silk" }])
    ).toEqual(["claim_mismatch"])
  })

  it.each([
    ["Rated 4.8/5 by customers", "review_or_rating_claim"],
    ["★★★★★ tote", "review_or_rating_claim"],
    ["Read our reviews", "review_or_rating_claim"],
    ["Über 500 Bewertungen", "review_or_rating_claim"],
    ["Klanten beoordeling 9", "review_or_rating_claim"],
    ["The best tote", "superlative_claim"],
    ["#1 tote in NL", "superlative_claim"],
    ["Die günstigste Tasche", "superlative_claim"],
    ["Guaranteed to last", "guarantee_claim"],
    ["Money-back promise", "guarantee_claim"],
    ["Heals back pain", "health_claim"],
    ["Klinisch getest", "health_claim"],
    ["Only today!", "scarcity_claim"],
    ["Bijna uitverkocht", "scarcity_claim"],
    ["Now €19", "price_claim_unverified"],
    ["Only 30% off", "discount_claim_unverified"],
    ["Jetzt Rabatt", "discount_claim_unverified"],
  ])("blocks %s", (headline, expected) => {
    const r = checkCreative(creative(headline), facts)
    expect(r.passed).toBe(false)
    expect(r.findings.map((f) => f.code)).toContain(expected)
    expect(r.findings.every((f) => f.severity === "blocker")).toBe(true)
  })

  it("checks the body as well as the headline", () => {
    const r = checkCreative(creative("Linen tote", "Customers love it"), facts)
    expect(r.findings).toEqual([
      { code: "review_or_rating_claim", severity: "blocker", field: "body" },
    ])
  })

  it("allows a price only when backed by a matching price fact", () => {
    expect(
      codes("Now €24,95", undefined, [{ key: "price_minor", value: 2495 }])
    ).toEqual([])
    expect(
      codes("Now €24,95", undefined, [{ key: "price_minor", value: 1995 }])
    ).toEqual(["claim_mismatch", "price_claim_unverified"])
    expect(
      checkCreative(
        creative("20% korting", "x", [{ key: "discount_bp", value: 2000 }]),
        { discount_bp: 2000 }
      ).passed
    ).toBe(true)
  })

  it("hashes facts independent of key order", () => {
    expect(factsHash({ a: 1, b: "x" })).toBe(factsHash({ b: "x", a: 1 }))
    expect(factsHash({ a: 1 })).not.toBe(factsHash({ a: 2 }))
  })
  it.each([
    ["CE certified tote", "certification_claim"],
    ["TÜV geprüft und zertifiziert", "certification_claim"],
    ["Gecertificeerd biologisch katoen", "certification_claim"],
    ["Non-toxic and BPA-free", "safety_claim"],
    ["Ungiftig und kindersicher", "safety_claim"],
    ["Proven to last for years", "performance_claim"],
    ["Wissenschaftlich bewiesen", "performance_claim"],
    ["Onbreekbaar en bewezen", "performance_claim"],
  ])(
    "blocks unsupported certification, safety and performance claims: %s",
    (text, code) => {
      const r = checkCreative(creative(text), facts)
      expect(r.passed).toBe(false)
      expect(r.findings.map((f) => f.code)).toContain(code)
    }
  )

  it("does not flag plain factual copy (66)", () => {
    expect(codes("Linen tote", "Made in Portugal. Machine washable.")).toEqual(
      []
    )
  })
})
