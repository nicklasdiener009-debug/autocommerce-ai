import { validInputs } from "../../__fixtures__/inputs"
import { CLAIM_TERMS, screenClaims } from "../claims"
import { isBlank } from "../helpers"
import { evaluateRules } from "../index"
import { LINK_ENDINGS } from "../text-screen"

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
    ["Verlicht pijn snel", "verlicht … *pijn"],
    ["Voorkomt ziekte", "voorkomt … *ziekte*"],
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
    ["zeros and dots", "0.".repeat(5000)],
    ["zeros and slashes", "/0".repeat(5000)],
    ["open tags", "<a ".repeat(3333)],
    ["open tag and words", "<x" + " y".repeat(4999)],
    ["open tag and spaces", "<x" + " ".repeat(9998)],
    ["spaced digits", "0" + " ".repeat(9998) + "0"],
    ["wide gaps", ("0" + " ".repeat(99)).repeat(100)],
    ["dates", "01.03.2026-".repeat(909)],
    ["size list", "Maat " + "000 ".repeat(2498)],
    ["labels", "Artikel-Nr. ".repeat(833)],
    ["spelled ats", "a [at".repeat(2000)],
    ["care fillers", "het best " + "met de ".repeat(1427)],
    ["care phrases", "am besten mit ".repeat(714)],
    ["complaints", "verlicht ".repeat(1111)],
    ["letters and stars", "voorkomt a b " + "c".repeat(9980)],
    ["invisible", "\u200b".repeat(10_000)],
  ])("screens %s in under 200 ms", (_n, text) => {
    const t0 = performance.now()
    run(text)
    expect(performance.now() - t0).toBeLessThan(200)
  })
})

describe("second review: phone boundaries and labels", () => {
  it.each([
    ["8 digits", "01234567", "passed"],
    ["9 digits", "012345678", "failed"],
    ["15 digits", "012345678901234", "failed"],
    ["16 digits", "0123456789012345", "passed"],
    ["8 digits in groups", "030 12345", "passed"],
    ["9 digits in groups", "030 123456", "failed"],
    ["8 digits after +", "+49 301234", "passed"],
    ["9 digits after +", "+49 3012345", "failed"],
    ["15 digits after +", "+49 3012345678901", "failed"],
  ])("%s: %s", (_n, number, expected) => {
    expect(clean(`Info ${number} hier`)).toBe(expected)
  })

  it.each([
    "Artikelnummer",
    "Artikelnr.",
    "Artikel-Nr.",
    "Art.-Nr.",
    "Art. nr.",
    "Artnr",
    "Bestellnummer",
    "Bestell-Nr.",
    "Best.-Nr.",
    "Modellnummer",
    "Modell-Nr.",
    "Modelnummer",
    "Produktnummer",
    "Produkt-Nr.",
    "Productnummer",
    "Seriennummer",
    "Serienummer",
    "EAN",
    "EAN-8",
    "EAN-13",
    "EAN-Code:",
    "GTIN",
    "GTIN-14",
    "UPC",
    "UPC-12",
    "ISBN",
    "ISBN-10",
    "SKU",
    "SKU #",
    "MPN",
  ])("%s exempts one unbroken number only", (label) => {
    expect(clean(`${label} 0123456789`)).toBe("passed")
    expect(clean(`${label} 030 1234567`)).toBe("failed")
    expect(clean(`${label} +49301234567`)).toBe("failed")
  })

  it.each(["Telefonnummer", "Tel.-Nr.", "Rufnummer", "Kundennr."])(
    "%s exempts nothing",
    (label) => {
      expect(clean(`${label} 0301234567`)).toBe("failed")
    }
  )
})

describe("second review: link endings", () => {
  it.each([...LINK_ENDINGS])(".%s", (tld) => {
    expect(clean(`Siehe beispiel.${tld}`)).toBe("failed")
    expect(clean(`Siehe BEISPIEL.${tld.toUpperCase()}/X`)).toBe("failed")
  })
  it.each(["nr", "xl", "xs", "jpg", "zzz"])(".%s is not an ending", (end) => {
    expect(clean(`Siehe beispiel.${end}`)).toBe("passed")
  })
})

describe("second review: invisible characters", () => {
  const invisible = [
    ...[0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x180b, 0x180e],
    ...[0x200b, 0x200c, 0x200d, 0x200e, 0x200f],
    ...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
    ...[0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2065],
    ...[0x2066, 0x2067, 0x2068, 0x2069, 0x206a, 0x206f],
    ...[0x3164, 0xfe00, 0xfe0f, 0xfeff, 0xffa0, 0xfff9, 0xfffb],
    ...[0xe0001, 0xe0041, 0xe0100, 0x0000, 0x0008, 0x001b, 0x007f],
  ].map((c) => [c.toString(16), String.fromCodePoint(c)] as const)
  const base = validInputs()
  const statusOf = (id: string, patch: Parameters<typeof validInputs>[0]) =>
    evaluateRules(validInputs(patch)).find((r) => r.check_id === id)!.status

  it.each(invisible)("U+%s hides nothing and is blank", (_c, ch) => {
    expect(clean(`Mail in${ch}fo@${ch}beispiel.de`)).toBe("failed")
    expect(clean(`Ruf 03${ch}0 123${ch}4567`)).toBe("failed")
    expect(screenClaims(`zerti${ch}fiziert`)).not.toEqual([])
    expect(isBlank(ch)).toBe(true)
    expect(isBlank(` ${ch} ${ch}`)).toBe(true)
    expect(isBlank(`${ch}a`)).toBe(false)
  })

  it("the blank braille cell separates and is blank", () => {
    expect(isBlank("\u2800")).toBe(true)
    expect(clean("Ruf 030\u28001234567")).toBe("failed")
  })

  it("invisible-only titles, descriptions and options fail", () => {
    for (const row of [
      { title: "\u2066\u2069", description: "ok" },
      { title: "ok", description: "\ufeff\u200b" },
    ])
      expect(
        statusOf("content.locales_complete", {
          content: { ...base.content, "nl-NL": row },
        })
      ).toBe("failed")
    for (const [title, value] of [
      ["Farbe", "\u200b"],
      ["\u200b", "Blau"],
    ])
      expect(
        statusOf("content.variant_options", {
          variants: [{ ...base.variants[0], options: { [title]: value } }],
        })
      ).toBe("failed")
  })

  it("options that only differ invisibly are duplicates", () => {
    expect(
      statusOf("content.variant_options", {
        variants: ["Blau", "Bl\u200bau"].map((Farbe, n) => ({
          ...base.variants[0],
          id: `v${n}`,
          options: { Farbe },
        })),
      })
    ).toBe("failed")
  })

  it("an invisible-only run ID, supplier status or GTIN is missing", () => {
    expect(
      statusOf("supplier.provenance", {
        link: { ...base.link, last_run_id: "\u200b" },
      })
    ).toBe("blocked")
    expect(
      statusOf("supplier.active", {
        supplier: { ...base.supplier, status: "\u200b" },
      })
    ).toBe("blocked")
    expect(
      statusOf("identity.gtin_present", {
        supplier_variants: [{ ...base.supplier_variants[0], gtin: "\u200b" }],
      })
    ).toBe("passed_with_warnings")
  })
})

describe("other texts a customer sees", () => {
  type Other = ReturnType<typeof validInputs>["other_texts"][number]
  const run = (id: string, ...other_texts: Other[]) =>
    evaluateRules(validInputs({ other_texts })).find((r) => r.check_id === id)!
  const value = (text: string): Other => ({
    locale: "nl-NL",
    field: "option.opt_1.value.1",
    text,
  })

  it("names locale and field of a finding, never the text", () => {
    const r = run(
      "content.clean_text",
      { locale: "de-DE", field: "subtitle", text: "Tel. 030 1234567" },
      value("winkel.nl")
    )
    expect(r.status).toBe("failed")
    expect(r.details.findings).toEqual([
      { field: "de-DE.subtitle", kind: "phone" },
      { field: "nl-NL.option.opt_1.value.1", kind: "url" },
    ])
    expect(JSON.stringify(r)).not.toMatch(/1234567|winkel/)
  })

  it("names locale and field of a claim", () => {
    const r = run("content.claims", value("Duurzame mok"))
    expect(r.status).toBe("requires_owner_approval")
    expect(r.details.matches).toEqual([
      {
        locale: "nl-NL",
        field: "option.opt_1.value.1",
        term: "duurzame*",
        group: "environmental",
        language: "nl",
      },
    ])
  })

  it("blocks an other text over the limit", () => {
    for (const id of ["content.clean_text", "content.claims"]) {
      const r = run(id, value("a".repeat(10_001)))
      expect(r.status).toBe("blocked")
      expect(r.details.too_long).toEqual(["nl-NL.option.opt_1.value.1"])
    }
  })

  it.each(["S.xl", "00 50 56 62 68", "12/16", "XL", "Beige", "0,5 l"])(
    "accepts the option value %j",
    (text) => {
      expect(run("content.clean_text", value(text)).status).toBe("passed")
      expect(run("content.claims", value(text)).status).toBe("passed")
    }
  )
})
