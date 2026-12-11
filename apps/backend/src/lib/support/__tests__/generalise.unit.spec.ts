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
