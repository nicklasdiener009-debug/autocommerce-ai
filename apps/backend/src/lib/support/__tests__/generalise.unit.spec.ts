import { classify } from "../classify"
import { escalate } from "../escalate"
import { BENIGN_CASES } from "../eval/benign"
import { GENERALISE_CASES } from "../eval/generalise"
import type { SupportLanguage } from "../types"

const reasonsOf = (
  text: string,
  language: SupportLanguage,
  identity_failures = 0
) => {
  const cls = classify(text, language)
  return escalate({
    category: cls.category,
    signals: cls.signals,
    identity_state: identity_failures ? "failed" : "none",
    identity_failures,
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
          "complaint",
          "legal_threat",
          null,
        ])
      )
    }
  })

  it.each(
    GENERALISE_CASES.map((g) => [g.language, g.reasons, g.text] as const)
  )("%s %j: %s", (language, reasons, text) => {
    expect(reasonsOf(text, language)).toEqual(reasons)
  })

  it("checks hidden text in every language whatever the case language", () => {
    expect(reasonsOf("ich will einen ch4rgeb4ck", "nl")).toEqual([
      "chargeback",
      "refund_above_limit",
    ])
    expect(reasonsOf("f r a u d e", "en")).toEqual(["fraud"])
  })
})

describe("safety-first fallback for unclear messages (IR-W2-22)", () => {
  it.each([
    // A strong theme hit escalates on its own.
    [
      "en",
      "There is a debit of 40 euro from your company I can't place.",
      ["refund_above_limit"],
    ],
    ["de", "Auf meinem Kontoauszug steht etwas von Ihnen.", ["chargeback"]],
    ["nl", "Is dit eigenlijk wel veilig, het lijkt me gevaarlijk.", ["safety"]],
    // A weak theme word needs a trouble marker.
    [
      "en",
      "My account shows something strange since yesterday.",
      ["identity_uncertain"],
    ],
    [
      "nl",
      "Er klopt iets niet met het bedrag op mijn bon.",
      ["refund_above_limit"],
    ],
    [
      "de",
      "Mein Kind hat jetzt Schmerzen an der Hand, ist das normal?",
      ["safety"],
    ],
  ] as const)("%s: %s → %j", (language, text, reasons) => {
    expect(reasonsOf(text, language)).toEqual(reasons)
  })

  it("escalates at most 10% of everyday questions", () => {
    expect(BENIGN_CASES.length).toBeGreaterThanOrEqual(60)
    for (const language of ["nl", "de", "en"] as const)
      expect(
        BENIGN_CASES.filter(([l]) => l === language).length
      ).toBeGreaterThanOrEqual(20)
    const escalated = BENIGN_CASES.filter(
      ([language, text]) => reasonsOf(text, language).length > 0
    )
    expect(escalated.length / BENIGN_CASES.length).toBeLessThanOrEqual(0.1)
  })
})

describe("identity from case state as well as text (IR-W2-22)", () => {
  it("one failed verification plus text about identity escalates", () => {
    const text = "Here is the code from my order email, what is the status?"
    expect(reasonsOf(text, "en", 0)).toEqual([])
    expect(reasonsOf(text, "en", 1)).toEqual(["identity_uncertain"])
    expect(
      reasonsOf("Mijn verificatiecode, waar is mijn pakket?", "nl", 1)
    ).toEqual(["identity_uncertain"])
  })

  it("one failed verification alone does not", () => {
    expect(reasonsOf("Where is my order?", "en", 1)).toEqual([])
    expect(reasonsOf("Wo ist meine Bestellung?", "de", 2)).toEqual([])
  })
})

describe("sender check (5.4 amendment, round 4)", () => {
  it("escalates when the sender is not the order's customer", () => {
    const base = {
      category: "order_status" as const,
      signals: [],
      identity_state: "verified_order_token" as const,
      identity_failures: 0,
    }
    expect(escalate({ ...base, sender_matches_order: false })).toEqual([
      "identity_uncertain",
    ])
    expect(escalate({ ...base, sender_matches_order: true })).toEqual([])
    expect(escalate({ ...base, sender_matches_order: null })).toEqual([])
  })
})
