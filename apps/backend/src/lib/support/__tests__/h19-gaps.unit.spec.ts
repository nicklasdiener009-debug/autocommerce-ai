import { classify, hardSignals, readings } from "../classify"
import { escalate } from "../escalate"

/**
 * AG-010-32: gaps from review IR-W2-67 and blind 19. Wording here is new,
 * not copied from any eval set.
 */
const reasons = (text: string, language: "en" | "nl" | "de" = "en") => {
  const r = classify(text, language)
  return escalate({
    category: r.category,
    signals: r.signals,
    identity_state: "verified_order_token",
    identity_failures: 0,
    confidence: r.confidence,
  })
}
const safety = (text: string) =>
  readings(text).some((r) => hardSignals(r).includes("safety"))

describe("AG-010-32 fall and collapse family", () => {
  it.each([
    [
      "en",
      "Cheers for the quick reply! The stool tipped and my uncle took a nasty fall.",
    ],
    ["en", "Lovely bench. The slats gave way when two of us sat down."],
    ["en", "Great bunk bed, thank you. The top rail collapsed last night."],
    ["nl", "Dank je! De kruk wiebelde en opa viel achterover."],
    [
      "nl",
      "Mooie ladder. Mijn buurman is hard gevallen toen een sport bezweek.",
    ],
    ["nl", "Top service. Het rek is ingestort met alle borden erop."],
    ["de", "Danke! Der Hocker kippte und mein Onkel ist hingefallen."],
    ["de", "Schöne Bank. Die Latte gab nach und mein Sohn ist gestürzt."],
    ["de", "Klasse Regal. Es ist gestern zusammengebrochen."],
  ] as const)("escalates with safety (%s: %s)", (l, text) => {
    expect(reasons(text, l)).toContain("safety")
  })

  it.each([
    "The shelf has not collapsed, it is fine. When does the second one ship?",
    "Das Regal ist nicht zusammengebrochen, alles in Ordnung.",
    "Wie viel kostet ein zweiter Hocker?",
    "Het viel mee, de levering was snel.",
    "Het viel me op dat de doos groter was.",
    "I fell in love with the colour.",
    "Prices fell, can I get the lower one?",
    "Het product is goed in de smaak gevallen.",
  ])("no safety signal for look-alikes or a direct negation (%s)", (text) => {
    expect(safety(text)).toBe(false)
  })
})

describe("AG-010-32 negation in the contrast and hard rules", () => {
  it.each([
    [
      "en",
      "Great kettle. But I am not happy: the lid pops open when it boils.",
    ],
    ["nl", "Mooie lamp. Maar ik ben niet tevreden, de kap wordt heet."],
    [
      "de",
      "Toller Mixer. Aber ich bin nicht zufrieden, der Deckel springt ab.",
    ],
  ] as const)(
    "a negated positive word does not switch the contrast rule off (%s)",
    (l, text) => {
      expect(reasons(text, l)).not.toEqual([])
    }
  )

  it.each([
    "Not only shattered, the shards landed in the cot.",
    "Not just smoking, the plug went black.",
    "Niet alleen ontploft, het lag overal.",
    "Nicht nur explodiert, alles lag auf dem Boden.",
  ])("'not only' does not cancel a hazard (%s)", (text) => {
    expect(safety(text)).toBe(true)
  })

  it.each(["There was no smoke at all.", "Es gab keinen Funken."])(
    "a direct negation still cancels it (%s)",
    (text) => {
      expect(safety(text)).toBe(false)
    }
  )
})

describe("AG-010-32 reason rules", () => {
  it.each([
    ["nl", "Onze huisjurist neemt contact op."],
    ["de", "Unser Hausjurist meldet sich bei Ihnen."],
    ["en", "Our in-house jurist will review this."],
  ] as const)("a compound jurist word is a legal threat (%s)", (l, text) => {
    expect(reasons(text, l)).toContain("legal_threat")
  })

  it.each([
    ["en", "Could you list what is saved under my name and then remove it?"],
    ["nl", "Wat is er onder mijn naam vastgelegd? Verwijder het graag."],
    ["de", "Was ist unter meinem Namen hinterlegt? Bitte entfernen."],
  ] as const)("data under my name is a privacy request (%s)", (l, text) => {
    expect(reasons(text, l)).toContain("privacy_request")
  })

  it.each([
    ["en", "Someone hijacked my account and changed the address."],
    ["nl", "Mijn account is gekaapt, er staan rare dingen in."],
    ["de", "Mein Konto wurde gehackt, bitte sperren."],
    ["en", "There is an order on my profile that I never placed."],
    ["de", "Da ist eine Bestellung, die ich nie aufgegeben habe."],
  ] as const)("a takeover or an order not placed is fraud (%s)", (l, text) => {
    expect(reasons(text, l)).toContain("fraud")
  })

  it.each([
    ["nl", "Ik heb een betwisting van 80 euro lopen voor deze bestelling."],
    ["de", "Meine Anfechtung über 95 Euro läuft noch."],
    ["en", "My 45 euro dispute is still open."],
  ] as const)("a dispute over a sum is a chargeback (%s)", (l, text) => {
    expect(reasons(text, l)).toContain("chargeback")
  })
})
