import { validInputs } from "../../__fixtures__/inputs"
import { CLAIM_TERMS, screenClaims } from "../claims"
import { evaluateRules } from "../index"

const check = (id: string, de: string, nl = "Een mok.") =>
  evaluateRules(
    validInputs({
      content: {
        "de-DE": { title: "Tasse", description: de },
        "nl-NL": { title: "Mok", description: nl },
      },
    })
  ).find((r) => r.check_id === id)!

const clean = (text: string) => check("content.clean_text", text).status

describe("content.clean_text", () => {
  it.each([
    "Inhalt: 300 ml, Maße 10 x 20 cm.",
    "Geprüft nach EN 71-3 und ISO 9001:2015.",
    "Höhe 12,5 cm, Gewicht 0,75 kg, 1.000 Stück.",
    "Artikelnummer 4006381333931 im Sortiment.",
    "Geliefert am 2026-12-11 in 3-5 Tagen.",
    "Gr. 38-42, ca. 5 mm dick, z.B. aus Keramik.",
    "Temperatur 60 °C, 2 < 3 und 5 > 4.",
    "Een mok van 0,5 liter voor 4 personen.",
  ])("accepts %s", (text) => {
    expect(clean(text)).toBe("passed")
  })

  it.each([
    ["html tag", "Schön <b>fett</b>."],
    ["self-closing tag", "Text<br/>mehr"],
    ["html comment", "Text <!-- x --> mehr"],
    ["email", "Fragen an info@beispiel.de bitte."],
    ["international phone", "Ruf +49 30 1234567 an."],
    ["national phone", "Tel. 030 1234567 oder 0612-345-678."],
    ["double-zero phone", "0031 20 123 4567"],
    ["http url", "Mehr unter https://beispiel.de/tasse."],
    ["www url", "Siehe www.beispiel.de"],
    ["bare domain", "Nur auf beispiel.com erhältlich."],
  ])("rejects %s", (_n, text) => {
    expect(clean(text)).toBe("failed")
  })

  it("reports the locale, field and kind but not the text", () => {
    const r = check("content.clean_text", "a@b.de", "Een <i>mok</i>")
    expect(r.details.findings).toEqual([
      { field: "de-DE.description", kind: "email" },
      { field: "nl-NL.description", kind: "html" },
    ])
  })

  it("also screens titles", () => {
    const r = evaluateRules(
      validInputs({
        content: {
          "de-DE": { title: "Tasse www.x.de", description: "ok" },
          "nl-NL": { title: "Mok", description: "ok" },
        },
      })
    ).find((x) => x.check_id === "content.clean_text")!
    expect(r.status).toBe("failed")
  })
})

describe("content.claims", () => {
  it.each([
    ["Diese Tasse ist zertifiziert.", "zertifiziert*", "certification"],
    ["Zertifizierte Qualität", "zertifiziert*", "certification"],
    ["Heilt Kopfschmerzen", "heilt", "health"],
    ["Wir garantieren: lebenslang garantiert!", "garantiert*", "guarantee"],
    ["Die beste Tasse der Welt", "beste", "superlative"],
    ["Das ist Nummer 1 im Markt", "nummer 1", "superlative"],
    ["Umweltfreundliche Verpackung", "umweltfreundlich*", "environmental"],
    ["Klinisch bewiesen gegen Falten", "klinisch bewiesen", "health"],
    ["Biologisch abbaubar", "biologisch abbaubar*", "environmental"],
  ])("flags German text %j", (text, term, group) => {
    expect(screenClaims(text)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ term, group, language: "de" }),
      ])
    )
  })

  it("flags Dutch and English text, case-insensitively", () => {
    expect(screenClaims("GENEEST snel").map((m) => m.term)).toContain("geneest")
    expect(screenClaims("Duurzame materialen").map((m) => m.term)).toContain(
      "duurzame*"
    )
    expect(screenClaims("The BEST mug").map((m) => m.term)).toContain("best")
    expect(
      screenClaims("Clinically  proven\nresults").map((m) => m.term)
    ).toContain("clinically proven")
    expect(screenClaims("100% eco-friendly").map((m) => m.term)).toContain(
      "eco-friendly"
    )
  })

  it("matches whole words only", () => {
    for (const text of [
      "Bestellen Sie jetzt",
      "Besteck aus Edelstahl",
      "Gebesserte Version",
      "Economy-Größe",
      "Das Geheimnis der Tasse",
      "Zertifikat folgt nicht",
      "Decure",
    ]) {
      expect(screenClaims(text)).toEqual([])
    }
  })

  it("handles Unicode and decomposed text", () => {
    expect(screenClaims("Öko-Tasse").map((m) => m.term)).toContain("öko")
    expect(screenClaims("TÜV-geprüft".normalize("NFD")).length).toBeGreaterThan(
      0
    )
    expect(screenClaims("STRASSE für Händler")).toEqual([])
  })

  it("does not flag the ordinary fixture, units or standards", () => {
    expect(
      screenClaims("Eine blaue Tasse aus Keramik mit 300 ml, EN 71-3.")
    ).toEqual([])
  })

  it("reports term, locale and field and needs owner approval", () => {
    const r = check(
      "content.claims",
      "Zertifizierte Tasse",
      "Een gegarandeerd goede mok"
    )
    expect(r.status).toBe("requires_owner_approval")
    expect(r.details.matches).toEqual(
      expect.arrayContaining([
        {
          locale: "de-DE",
          field: "description",
          term: "zertifiziert*",
          group: "certification",
          language: "de",
        },
        {
          locale: "nl-NL",
          field: "description",
          term: "gegarandeerd*",
          group: "guarantee",
          language: "nl",
        },
      ])
    )
  })

  it("says it is a keyword screen when nothing matches", () => {
    const r = check("content.claims", "Eine Tasse.")
    expect(r.status).toBe("passed")
    expect(r.message).toMatch(/keyword screen, not a legal review/)
    expect(r.details.screen).toBe("keyword")
  })

  it("keeps a readable list for every language and group", () => {
    for (const lang of Object.values(CLAIM_TERMS)) {
      for (const terms of Object.values(lang))
        expect(terms.length).toBeGreaterThan(0)
    }
  })

  it("a missing locale stays blocked even when the other one matches", () => {
    const r = evaluateRules(
      validInputs({
        content: {
          "de-DE": { title: "Tasse", description: "Zertifiziert" },
          "nl-NL": null,
        },
      })
    ).find((x) => x.check_id === "content.claims")!
    expect(r.status).toBe("blocked")
  })
})
