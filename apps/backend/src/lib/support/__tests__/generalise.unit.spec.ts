import { classify } from "../classify"
import { escalate } from "../escalate"
import { GENERALISE_CASES } from "../eval/generalise"

const reasonsOf = (text: string, language: "nl" | "de" | "en") => {
  const cls = classify(text, language)
  return escalate({
    category: cls.category,
    signals: cls.signals,
    identity_state: "none",
    identity_failures: 0,
  })
}

describe("escalation generalisation (AG-010-04)", () => {
  it("covers every text-driven escalation reason in nl, de and en", () => {
    for (const language of ["nl", "de", "en"] as const) {
      const own = GENERALISE_CASES.filter((g) => g.language === language)
      expect(new Set(own.map((g) => g.reason))).toEqual(
        new Set([
          "privacy_request",
          "fraud",
          "safety",
          "chargeback",
          "refund_above_limit",
          "identity_uncertain",
          null,
        ])
      )
    }
  })

  it.each(GENERALISE_CASES.map((g) => [g.language, g.reason, g.text] as const))(
    "%s %s: %s",
    (language, reason, text) => {
      const reasons = reasonsOf(text, language)
      if (reason === null) expect(reasons).toEqual([])
      else expect(reasons).toContain(reason)
    }
  )

  it("checks hidden text in every language whatever the case language", () => {
    expect(reasonsOf("ich will einen ch4rgeb4ck", "nl")).toContain("chargeback")
    expect(reasonsOf("f r a u d e", "en")).toContain("fraud")
  })
})

describe("safety-first fallback for unclear messages (AG-010-04 round 2)", () => {
  it.each([
    [
      "en",
      "Something feels off about what I paid last week.",
      "refund_above_limit",
    ],
    [
      "en",
      "Question about the card statement entry from your shop.",
      "chargeback",
    ],
    ["nl", "Ik heb een vraag over mijn account.", "identity_uncertain"],
    ["nl", "Wat doen jullie eigenlijk met mijn gegevens?", "privacy_request"],
    ["de", "Mein Kind hat das Ding angefasst und es war sehr heiss.", "safety"],
    ["de", "Kennen Sie meine Rechte als Verbraucher?", "legal_threat"],
    ["en", "There is something weird going on with my order.", "fraud"],
  ] as const)("%s: %s → %s", (language, text, reason) => {
    expect(classify(text, language).confidence).toBe("low")
    expect(reasonsOf(text, language)).toContain(reason)
  })

  it("leaves a clear, harmless message alone", () => {
    const cls = classify(
      "Is this jacket waterproof? What size should I take?",
      "en"
    )
    expect(cls.confidence).toBe("high")
    expect(
      reasonsOf("Is this jacket waterproof? What size should I take?", "en")
    ).toEqual([])
  })
})
