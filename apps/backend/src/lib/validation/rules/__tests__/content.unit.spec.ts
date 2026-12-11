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
    ["Wir garantieren: lebenslang garantiert!", "garanti*", "guarantee"],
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

describe("review fixes: clean_text", () => {
  it.each([
    "Größen 0-3 3-6 6-9 9-12 Monate",
    "Maten: 0-3 / 3-6 / 6-12 / 12-18 maanden",
    "01.01.2026 - 31.12.",
    "EAN 0012345678905",
    "GTIN: 0401234567890",
    "Artikelnummer 0123-456-789",
    "keramiek.De mok",
    "materiaal.Info over",
    "Look.At home",
  ])("does not flag %j", (text) => {
    expect(clean(text)).toBe("passed")
  })

  it.each([
    "24/7 0612345678",
    "300\n030 1234567",
    "06–12345678",
    "+49 30 1234567",
    "wa.me/31612345678",
    "bit.ly/abc",
    "beispiel.fr",
    "<svg/onload=x>",
    "Bild <img src=x",
    "Tel.-Nr. 030 1234567",
    "Telefonnummer 030 1234567",
    "(030) 1234567",
  ])("flags %j", (text) => {
    expect(clean(text)).toBe("failed")
  })

  it("sees through soft hyphens and zero-width characters", () => {
    expect(clean("Mail info@\u200Bbeispiel.de")).toBe("failed")
    expect(clean("Schön <\u200Bb>fett")).toBe("failed")
    expect(clean("Ruf +49\u00AD30\u200B1234567")).toBe("failed")
  })
})

describe("review fixes: claims", () => {
  const terms = (text: string) => screenClaims(text).map((m) => m.term)

  it.each([
    ["Klinisch getestete Creme", "klinisch getestet*"],
    ["Klimaatneutrale mok", "klimaatneutra*"],
    ["Plasticvrije verpakking", "plasticvrij*"],
    ["Goedgekeurde mok", "goedgekeurd*"],
    ["Gekeurde mok", "gekeurd*"],
    ["Wir garantieren Qualität", "garanti*"],
    ["Met twee garanties", "garanti*"],
    ["Entzündungshemmende Salbe", "entzündungshemmend*"],
    ["Pijnstillende crème", "pijnstillend*"],
    ["Antibakterielle Oberfläche", "antibakteriell*"],
    ["Antibacteriële coating", "antibacteri*"],
    ["Geneeskrachtige kruiden", "geneeskrachtig*"],
    ["Verlicht pijn snel", "verlicht pijn"],
    ["Voorkomt ziekte", "voorkomt ziekte*"],
  ])("flags %j", (text, term) => {
    expect(terms(text)).toContain(term)
  })

  it("flags the inflections inside the full check", () => {
    for (const t of ["Klinisch getestete Creme", "Pijnstillende crème"]) {
      expect(check("content.claims", "Eine Tasse.", t).status).toBe(
        "requires_owner_approval"
      )
    }
  })

  it("matches through soft hyphens and zero-width characters", () => {
    expect(terms("Zer\u00ADtifiziert")).toContain("zertifiziert*")
    expect(terms("gar\u200Banti\u200Be")).toContain("garanti*")
  })

  it.each([
    "Am besten von Hand waschen",
    "Het best te combineren met een bord",
    "Das verlicht den Raum",
    "Hij voorkomt dat het lekt",
    "Het licht verlicht de tafel",
  ])("does not flag %j", (text) => {
    expect(screenClaims(text)).toEqual([])
  })

  it.each(["Die beste Tasse", "Een beste mok", "Het beste product"])(
    "still flags %j",
    (text) => {
      expect(terms(text)).toContain("beste")
    }
  )

  it("fails on a rejected claims attestation even without flagged terms", () => {
    const base = validInputs()
    const rejected = {
      id: "vatt_claims",
      kind: "claims" as const,
      decision: "rejected" as const,
      reason_code: "r",
      catalogue_hash: base.catalogue_hash,
      decided_by: "user_1",
      decided_at: "2026-12-11T11:00:00.000Z",
    }
    const claims = (patch: Partial<typeof base>) =>
      evaluateRules(validInputs(patch)).find(
        (r) => r.check_id === "content.claims"
      )!
    const plain = {
      "de-DE": { title: "Tasse", description: "Eine Tasse." },
      "nl-NL": { title: "Mok", description: "Een mok." },
    }
    expect(claims({ content: plain }).status).toBe("passed")
    expect(
      claims({ content: plain, attestations: [...base.attestations, rejected] })
        .status
    ).toBe("failed")
    // Missing locale: blocked, unless rejected.
    const oneLocale = { ...plain, "nl-NL": null }
    expect(claims({ content: oneLocale }).status).toBe("blocked")
    expect(
      claims({
        content: oneLocale,
        attestations: [...base.attestations, rejected],
      }).status
    ).toBe("failed")
    // A rejection for older content does not count.
    expect(
      claims({
        content: plain,
        attestations: [
          ...base.attestations,
          { ...rejected, catalogue_hash: "old" },
        ],
      }).status
    ).toBe("passed")
  })
})

describe("review fixes: long and hostile text", () => {
  const row = (description: string) => ({
    "de-DE": { title: "Tasse", description },
    "nl-NL": { title: "Mok", description: "Een mok." },
  })
  const run = (description: string) =>
    evaluateRules(validInputs({ content: row(description) })).filter((r) =>
      ["content.clean_text", "content.claims"].includes(r.check_id)
    )

  it("blocks a field over 10,000 characters without running the patterns", () => {
    for (const r of run("<b>" + "a".repeat(10_000))) {
      expect(r.status).toBe("blocked")
      expect(r.details.too_long).toEqual(["de-DE.description"])
    }
    for (const r of run("zertifiziert " + "a ".repeat(6000)))
      expect(r.status).toBe("blocked")
  })

  it("screens exactly 10,000 characters", () => {
    expect(run("a".repeat(10_000)).map((r) => r.status)).toEqual([
      "passed",
      "passed",
    ])
  })

  it.each([
    ["no spaces", "a".repeat(10_000)],
    ["dots", "a.".repeat(5000)],
    ["hyphens", "a-".repeat(5000)],
    ["zeros", "0-".repeat(5000)],
    ["digit groups", "0 1 ".repeat(2500)],
    ["digits", "0".repeat(10_000)],
    ["ats", "a@".repeat(5000)],
    ["at signs", "@".repeat(10_000)],
    ["angle brackets", "<".repeat(10_000)],
    ["domains", "a.b.".repeat(2500)],
    ["slashes", "://".repeat(3333)],
    ["unicode", "é".repeat(10_000)],
  ])("screens %s in under 200 ms", (_n, text) => {
    const t0 = performance.now()
    run(text)
    expect(performance.now() - t0).toBeLessThan(200)
  })
})
