import { describe, expect, it } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import {
  legalDoc,
  legalHref,
  legalPages as LEGAL_SLUGS,
  legalTitle,
} from "@/lib/legal"
import { PLACEHOLDER, readSeller } from "@/lib/legal-content/seller"

const full = readSeller({
  LEGAL_SELLER_NAME: "Test BV",
  LEGAL_SELLER_ADDRESS: "Teststraat 1, 1234 AB Teststad",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  LEGAL_DELIVERY_DAYS: "2-4",
  LEGAL_PAYMENT_METHODS: "Kreditkarte",
})

function text(locale: "nl" | "de", seller = full) {
  return LEGAL_SLUGS.map((slug) =>
    legalDoc(locale, slug, seller)
      .sections.flatMap((s) => [s.heading, ...s.paragraphs, ...(s.items ?? [])])
      .join("\n")
  ).join("\n")
}

describe("legal pages", () => {
  it("have content for every slug and locale", () => {
    for (const locale of ["nl", "de"] as const) {
      for (const slug of LEGAL_SLUGS) {
        const doc = legalDoc(locale, slug, full)
        expect(doc.sections.length, `${locale}/${slug}`).toBeGreaterThan(0)
        expect(legalTitle(locale === "nl" ? nl : de, slug)).toBeTruthy()
      }
    }
  })

  it("show placeholders, not data, when the seller is not configured", () => {
    const seller = readSeller({})
    expect(seller.incomplete).toBe(true)
    expect(text("nl", seller)).toContain(PLACEHOLDER)
    expect(readSeller({ LEGAL_SELLER_NAME: "a" }).incomplete).toBe(true)
    expect(full.incomplete).toBe(false)
    // a missing delivery time alone keeps the draft banner on
    const noDelivery = readSeller({
      LEGAL_SELLER_NAME: "a",
      LEGAL_SELLER_ADDRESS: "b",
      LEGAL_SELLER_EMAIL: "c",
    })
    expect(noDelivery.incomplete).toBe(true)
  })

  it("lists the ac_orders cookie in both cookie lists", () => {
    for (const locale of ["nl", "de"] as const) {
      expect(text(locale)).toContain("ac_orders")
    }
  })

  it("states the real lifetime of every cookie in both lists (B134-03)", () => {
    const life = {
      nl: ["(30 dagen)", "(1 jaar)"],
      de: ["(30 Tage)", "(1 Jahr)"],
    }
    for (const locale of ["nl", "de"] as const) {
      const t = text(locale)
      for (const name of ["ac_cart", "ac_locale", "ac_orders", "ac_order_"]) {
        expect(t).toContain(name)
      }
      for (const l of life[locale]) expect(t).toContain(l)
    }
  })

  it("strips markup and control characters from seller values", () => {
    const seller = readSeller({ LEGAL_SELLER_NAME: "<b>X</b>\nY" })
    expect(seller.name).not.toMatch(/[<>\n]/)
  })

  it("never mention the discontinued EU ODR platform", () => {
    expect(text("nl") + text("de")).not.toMatch(
      /ec\.europa\.eu\/consumers\/odr|ODR/i
    )
  })

  it("state the 14 day withdrawal period and include the model form", () => {
    expect(text("nl")).toMatch(/14 dagen/)
    expect(text("de")).toMatch(/14 Tage/)
    expect(text("nl")).toMatch(/Modelformulier/)
    expect(text("de")).toMatch(/Muster-Widerrufsformular/)
  })

  it("address German readers with du, not Sie", () => {
    const body = text("de")
    expect(body).toMatch(/\bdu\b|\bdein/)
    expect(body).not.toMatch(/\bSie\b|\bIhre?[mnrs]?\b/)
  })
})

// B162-04 legal self-review: each check names its primary source.
describe("legal self-review B162-04", () => {
  it("withdrawal text keeps the model sentences (CRD Annex I(A); Anlage 1 zu Art. 246a § 1 Abs. 2 EGBGB)", () => {
    const de_ = text("de")
    expect(de_).toMatch(/Zur Wahrung der Widerrufsfrist reicht es aus/)
    expect(de_).toMatch(
      /in keinem Fall werden dir wegen dieser Rückzahlung Entgelte berechnet/
    )
    expect(de_).toMatch(/Die Frist ist gewahrt, wenn du die Waren vor Ablauf/)
    expect(de_).toMatch(/günstigste Standardlieferung/)
    const nl_ = text("nl")
    expect(nl_).toMatch(/volstaat het dat je je mededeling/)
    expect(nl_).toMatch(/in geen geval worden je voor die terugbetaling kosten/)
    expect(nl_).toMatch(/op tijd als je de zaken terugstuurt/)
    expect(nl_).toMatch(/goedkoopste standaardlevering/)
  })

  it("terms explain the technical steps, corrections, storage and language (Art. 246c EGBGB; art. 6:227b BW)", () => {
    for (const [locale, re] of [
      [
        "de",
        [
          /Zahlungspflichtig bestellen/,
          /Eingabefehler korrigieren/,
          /Vertragstext/,
          /Vertragssprache ist Deutsch/,
          /Verhaltenskodex/,
        ],
      ],
      [
        "nl",
        [
          /Bestelling met betalingsverplichting/,
          /Invoerfouten herstellen/,
          /Wij bewaren de overeenkomst/,
          /in het Nederlands gesloten/,
          /gedragscode/,
        ],
      ],
    ] as const) {
      const t = text(locale)
      for (const r of re) expect(t, `${locale} ${r}`).toMatch(r)
    }
  })

  it("terms name the accepted payment methods, placeholder when unset (§ 312j(1) BGB)", () => {
    expect(text("de")).toContain("Akzeptierte Zahlungsarten: Kreditkarte.")
    expect(text("nl")).toContain("Geaccepteerde betaalmethoden: Kreditkarte.")
    const noMethods = readSeller({
      LEGAL_SELLER_NAME: "a",
      LEGAL_SELLER_ADDRESS: "b",
      LEGAL_SELLER_EMAIL: "c",
      LEGAL_DELIVERY_DAYS: "2",
    })
    expect(noMethods.incomplete).toBe(true)
    expect(text("de", noMethods)).toContain(
      `Akzeptierte Zahlungsarten: ${PLACEHOLDER}`
    )
  })

  it("privacy notice covers Art. 13 GDPR items (logs, objection, consent withdrawal, requirement, no automated decisions)", () => {
    for (const [locale, re] of [
      [
        "de",
        [
          /lit\. f/,
          /Art\. 21 DSGVO/,
          /mit Wirkung für die Zukunft widerrufen/,
          /Ohne sie können wir deine Bestellung nicht annehmen/,
          /Art\. 22 DSGVO/,
          /Standardvertragsklauseln/,
        ],
      ],
      [
        "nl",
        [
          /sub f/,
          /art\. 21 AVG/,
          /Toestemming .* kun je altijd intrekken/,
          /Zonder deze gegevens kunnen we je bestelling niet aannemen/,
          /art\. 22 AVG/,
          /modelcontractbepalingen/,
        ],
      ],
    ] as const) {
      const t = text(locale)
      for (const r of re) expect(t, `${locale} ${r}`).toMatch(r)
    }
  })

  it("never makes a return pre-announcement a condition of withdrawal (Art. 11(1) CRD)", () => {
    expect(text("de")).toMatch(/keine Voraussetzung für deinen Widerruf/)
    expect(text("nl")).toMatch(/geen voorwaarde voor je herroeping/)
  })

  it("terms have a complaints section in both languages (Art. 6(1)(d) CRD)", () => {
    expect(text("de")).toMatch(/Beschwerden kannst du an/)
    expect(text("nl")).toMatch(/Klachten kun je indienen/)
  })

  it("checkout notes carry no lawyer-review placeholder", () => {
    for (const d of [de, nl]) {
      expect(d.legal.checkoutWithdrawalNote).not.toMatch(
        /PLATZHALTER|PLACEHOLDER/
      )
    }
  })
})

describe("legal content facts", () => {
  it("states the D-045 shipping rates", () => {
    expect(text("nl")).toMatch(/4,95/)
    expect(text("nl")).toMatch(/EUR 50/)
    expect(text("de")).toMatch(/5,95/)
    expect(text("de")).toMatch(/EUR 50/)
  })
  it("links by locale", () => {
    expect(legalHref("de", "cookies")).toBe("/de/legal/cookies")
  })
})
