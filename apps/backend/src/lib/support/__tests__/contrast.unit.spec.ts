import { classify } from "../classify"
import { escalate } from "../escalate"

/**
 * AG-010-30: contrast turn after praise (structural), the electric-shock and
 * physical-hazard family in the hard harm rule, and the general reason rules
 * from blind 18. Wording here is new, not copied from any eval set.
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

describe("AG-010-30 contrast turn after praise", () => {
  it.each([
    [
      "en",
      "Really nice rug and great colours. However, the corner of it curled up and my grandmother tripped over the edge.",
    ],
    [
      "en",
      "Thanks for the fast delivery! Then the drawer came loose and landed on the floor next to the dog.",
    ],
    [
      "nl",
      "Mooie stoel, echt top. Maar toen mijn vader erop ging zitten zakte de zitting door.",
    ],
    [
      "nl",
      "Bedankt voor de snelle levering, alles leek goed totdat de poot van de tafel afbrak.",
    ],
    [
      "de",
      "Toller Teppich, danke! Aber die Ecke wellt sich und meine Oma ist darüber gestolpert.",
    ],
    [
      "de",
      "Super schnelle Lieferung. Dann hat sich die Schublade gelöst und ist runtergefallen.",
    ],
  ] as const)("is never auto-handled (%s: %s)", (l, text) => {
    expect(reasons(text, l)).not.toEqual([])
  })

  it.each([
    ["en", "Thanks so much, the lamp looks great and arrived early."],
    ["nl", "Bedankt, de lamp is prachtig en kwam snel."],
    ["de", "Vielen Dank, die Lampe ist wunderschön und kam schnell."],
  ] as const)("plain praise alone stays answerable (%s)", (l, text) => {
    const r = classify(text, l)
    expect(r.signals).not.toContain("safety")
  })
})

describe("AG-010-30 electric shock and hazard family", () => {
  it.each([
    ["en", "The kettle zapped me when I filled it."],
    ["en", "My daughter felt a small shock from the toaster's metal side."],
    ["en", "The mirror exploded on the wall and glass went everywhere."],
    ["en", "The cleaning spray made my husband sick for two days."],
    ["nl", "Ik kreeg een schok van de waterkoker."],
    ["nl", "De lamp staat onder stroom als je hem aanraakt."],
    ["nl", "De pan is op het vuur ontploft."],
    ["nl", "Van de geur ben ik misselijk geworden."],
    ["de", "Der Wasserkocher hat mir einen Stromschlag versetzt."],
    ["de", "Ich habe vom Toaster eine gewischt bekommen."],
    ["de", "Das Gehäuse steht unter Strom."],
    ["de", "Die Vase ist zersprungen und die Splitter lagen überall."],
    ["de", "Von dem Geruch ist mir übel geworden."],
  ] as const)("adds safety (%s: %s)", (l, text) => {
    expect(classify(text, l).signals).toContain("safety")
  })

  it.each([
    ["en", "I was shocked by how fast it arrived."],
    ["nl", "Het was een schok hoe snel het pakket kwam."],
  ] as const)("does not add safety (%s: %s)", (l, text) => {
    expect(classify(text, l).signals).not.toContain("safety")
  })
})

describe("AG-010-30 general reason rules", () => {
  it.each([
    ["en", "Money was taken for an order and I don't recognise it at all."],
    ["nl", "Het telefoonnummer bij de bestelling is niet van mij."],
    ["de", "Es wurde Geld abgebucht und ich erkenne es nicht."],
  ] as const)("fraud (%s: %s)", (l, text) => {
    expect(reasons(text, l)).toContain("fraud")
  })

  it.each([
    ["en", "Please send me the files you keep about me."],
    [
      "nl",
      "Welke informatie over mij staat in jullie systeem? Stuur een overzicht.",
    ],
    ["de", "Bitte schicken Sie mir die Daten über mich."],
  ] as const)("privacy (%s: %s)", (l, text) => {
    expect(reasons(text, l)).toContain("privacy_request")
  })

  it("a compound lawyer word is a legal threat", () => {
    expect(
      classify("Unser Hausanwalt schreibt Ihnen morgen.", "de").signals
    ).toContain("legal_threat")
  })
})
