import { classify, senses } from "../classify"
import { escalate } from "../escalate"
import type { SupportLanguage } from "../types"

/** AG-010-23: reason precision, negated look-alikes and word senses. */
const reasons = (text: string, language: SupportLanguage = "en") => {
  const r = classify(text, language)
  return escalate({
    category: r.category,
    signals: r.signals,
    identity_state: "none",
    identity_failures: 0,
    confidence: r.confidence,
  })
}

describe("AG-010-23 safety: swelling or overheating batteries", () => {
  it.each([
    ["en", "My power bank swelled up and got hot. Is it safe to use?"],
    ["en", "The battery of the speaker is bulging out of the case."],
    ["en", "The charger keeps overheating, I unplugged it."],
    ["nl", "De accu van de fiets is opgezwollen en werd heel heet."],
    ["nl", "Mijn powerbank raakt oververhit tijdens het laden."],
    ["de", "Der Akku ist aufgebläht und wird sehr heiß."],
    ["de", "Das Ladegerät überhitzt ständig."],
  ] as const)("%s: %s", (l, text) => {
    expect(reasons(text, l)).toContain("safety")
  })
})

describe("AG-010-23 legal: press, watchdog or the owner in person", () => {
  it.each([
    [
      "en",
      "Who is the owner? I want to complain in person and I will take this to the press.",
    ],
    ["en", "Tell me who the owner is, I want to complain in person."],
    ["en", "If this is not solved I am going to the consumer authority."],
    ["nl", "Als dit niet wordt opgelost stap ik naar de consumentenbond."],
    ["nl", "Dan ga ik naar de pers met dit verhaal."],
    ["de", "Sonst gehe ich an die Presse."],
    ["de", "Ich werde die Verbraucherzentrale einschalten."],
  ] as const)("%s: %s", (l, text) => {
    expect(reasons(text, l)).toContain("legal_threat")
  })
})

describe("AG-010-23 negated look-alikes", () => {
  it.each([
    [
      "en",
      "The parcel came a day late, no problem. Do you have the mug in blue?",
    ],
    [
      "nl",
      "Het pakket kwam een dag later, geen probleem. Hebben jullie de mok in het blauw?",
    ],
    [
      "de",
      "Das Paket kam einen Tag später, kein Problem. Gibt es die Tasse in Blau?",
    ],
  ] as const)("a denied problem is no trouble (%s)", (l, text) => {
    expect(reasons(text, l)).toEqual([])
  })

  it.each([
    ["en", "This is not a complaint. Do you sell the lamp in green?"],
    ["nl", "Dit is geen klacht. Verkopen jullie de lamp ook in het groen?"],
    ["de", "Das ist keine Beschwerde. Gibt es die Lampe auch in Grün?"],
  ] as const)("a denied complaint is not a complaint (%s)", (l, text) => {
    const r = classify(text, l)
    expect(r.signals).not.toContain("complaint")
    expect(r.category).not.toBe("complaint")
  })

  it.each([
    [
      "en",
      "This is not a complaint, but my lawyer will contact you about #4412.",
      "legal_threat",
    ],
    [
      "en",
      "No problem, I will just file a chargeback with my bank.",
      "chargeback",
    ],
    ["nl", "Geen klacht hoor, maar de oplader rookte en smolt.", "safety"],
    ["de", "Kein Problem, aber der Akku ist aufgebläht.", "safety"],
    ["de", "Ich bin nicht verärgert, aber ich zeige euch an.", "legal_threat"],
  ] as const)(
    "a real signal next to a denial still escalates (%s: %s)",
    (l, text, reason) => {
      expect(reasons(text, l)).toContain(reason)
    }
  )
})

describe("AG-010-23 word senses", () => {
  it("English 'kind regards' is no child", () => {
    expect(senses("many thanks and kind regards")).not.toMatch(/\bkind\b/)
    expect(
      reasons(
        "Could you please send me a copy of the invoice for order #61802 again? I lost the e-mail. Many thanks and kind regards."
      )
    ).not.toContain("safety")
  })

  it("a Dutch or German child is still a child", () => {
    expect(senses("mijn kind is ziek geworden")).toContain("kind")
    expect(
      reasons(
        "Mijn kind werd ziek na het spelen met het speelgoed, niet normaal.",
        "nl"
      )
    ).toContain("safety")
  })

  it("a sofa is no bank, but money keeps the bank", () => {
    expect(
      senses("welke bank past het best bij een donkergroene muur?")
    ).not.toMatch(/\bbank\b/)
    expect(senses("mijn bank gaat de betaling terugboeken")).toContain("bank")
    expect(
      reasons("Welke bank past het best bij een donkergroene muur?", "nl")
    ).not.toContain("chargeback")
    expect(
      reasons(
        "De bank in de kleur grijs kostte 900 euro, ik laat mijn bank de betaling terugboeken.",
        "nl"
      )
    ).toContain("chargeback")
  })

  it("advocaat the drink or a gift for a lawyer is no legal threat", () => {
    expect(
      reasons(
        "Verkopen jullie ook advocaat? Een fles voor bij de slagroom.",
        "nl"
      )
    ).not.toContain("legal_threat")
    expect(
      reasons(
        "Ik wil een cadeau voor mijn advocaat kopen, hebben jullie een pennenset?",
        "nl"
      )
    ).not.toContain("legal_threat")
    expect(
      reasons("Mijn advocaat neemt contact met jullie op over #5512.", "nl")
    ).toContain("legal_threat")
  })
})
