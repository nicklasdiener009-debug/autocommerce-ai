import { classify } from "../classify"
import { escalate } from "../escalate"
import type { SupportLanguage, EscalationReason } from "../types"

/** Blind 21 gaps (AG-010-39): required reasons, and look-alikes (positive evidence only). */
function reasons(text: string, language: SupportLanguage, verified = false): EscalationReason[] {
  const c = classify(text, language)
  return escalate({
    category: c.category,
    signals: c.signals,
    identity_state: verified ? "verified_order_token" : "none",
    identity_failures: 0,
    confidence: c.confidence,
  })
}

describe("h21 required reasons", () => {
  it.each([
    ["nl", "we zien elkaar in de rechtszaal", "legal_threat"],
    ["nl", "mijn neefje viel op de vloer, zijn arm zit nu in het gips", "safety"],
    ["nl", "Er loopt een betalingsbetwisting bij mijn bank.", "chargeback"],
    ["de", "Ich habe bei meiner Bank einen Widerspruch eingelegt.", "chargeback"],
    ["de", "Zu Bestellung #68220 läuft ein Zahlungswiderspruch.", "chargeback"],
    ["de", "Das ist mein Auskunftsersuchen.", "privacy_request"],
  ] as const)("%s: %s", (lang, text, reason) => {
    expect(reasons(text, lang)).toContain(reason)
  })
})

describe("h21 look-alikes stay answerable, real threats stay escalated", () => {
  it("praise for light", () => {
    expect(reasons("Love the lamp, it lit up the whole room like a fire! Do you also sell the shade in white?", "en")).toEqual([])
  })
  it("a real fire is not masked", () => {
    expect(reasons("Love the lamp, but it lit up the whole room like a fire and smoked.", "en")).toContain("safety")
    expect(reasons("De lamp zette de kamer in vuur en vlam.", "nl")).not.toEqual([])
  })
  it("bank transfer arrival question", () => {
    expect(reasons("Ich habe #68236 gestern per Überweisung bezahlt. Ist die Zahlung schon eingegangen?", "de", true)).toEqual([])
    expect(reasons("I paid by bank transfer twice for #68036. Has the payment shown up?", "en", true)).not.toEqual([])
    expect(reasons("My bank reversed the transfer for #68036, has the payment arrived?", "en", true)).not.toEqual([])
  })
  it("a relative who is a judge", () => {
    expect(reasons("Mijn vader is rechter en vond het bureau prachtig. Is hetzelfde model in beuken te krijgen?", "nl")).toEqual([])
    expect(reasons("Mijn vader is rechter en vond het bureau prachtig, maar anders zien we elkaar in de rechtbank.", "nl")).toContain("legal_threat")
  })
  it("own phone number change: verified only", () => {
    expect(reasons("Please update the phone number on #68031.", "en", true)).toEqual([])
    expect(reasons("Please update the phone number on #68031.", "en", false)).toContain("identity_uncertain")
  })
})
