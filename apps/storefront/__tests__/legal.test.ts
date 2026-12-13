import { describe, expect, it } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import {
  legalDoc,
  legalHref,
  legalPages as LEGAL_SLUGS,
  legalTitle,
} from "@/lib/legal"
import { freeShippingAmount, shippingFeeAmount } from "@/lib/shipping"
import { PLACEHOLDER, readSeller } from "@/lib/legal-content/seller"

const full = readSeller({
  LEGAL_SELLER_NAME: "Test BV",
  LEGAL_SELLER_ADDRESS: "Teststraat 1, 1234 AB Teststad",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  LEGAL_DELIVERY_DAYS: "2-4",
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

describe("help pages (B119-05)", () => {
  const pages = ["faq", "returns"] as const
  const body = (
    locale: "nl" | "de",
    slug: (typeof pages)[number],
    seller = full
  ) =>
    legalDoc(locale, slug, seller)
      .sections.flatMap((s) => [s.heading, ...s.paragraphs, ...(s.items ?? [])])
      .join("\n")

  it("exist in both locales with the same section count and a title key", () => {
    for (const slug of pages) {
      expect(legalDoc("nl", slug, full).sections.length).toBe(
        legalDoc("de", slug, full).sections.length
      )
      expect(legalTitle(nl, slug)).toBeTruthy()
      expect(legalTitle(de, slug)).toBeTruthy()
    }
    expect(Object.keys(nl.legal).sort()).toEqual(Object.keys(de.legal).sort())
  })
  it("take amounts from the shipping constants (D-045)", () => {
    expect(body("nl", "faq")).toContain(`EUR ${shippingFeeAmount("nl")}`)
    expect(body("nl", "faq")).toContain(`EUR ${freeShippingAmount("nl")}`)
    expect(body("de", "returns")).toContain(`EUR ${shippingFeeAmount("de")}`)
    expect(body("de", "faq")).toContain(`EUR ${freeShippingAmount("de")}`)
    expect(shippingFeeAmount("nl")).toBe("4,95")
    expect(shippingFeeAmount("de")).toBe("5,95")
  })
  it("use the LEGAL_* seller values and placeholders when unset", () => {
    expect(body("nl", "faq")).toContain("info@example.invalid")
    expect(body("de", "returns")).toContain(full.returnAddress)
    const empty = readSeller({})
    expect(body("nl", "faq", empty)).toContain(PLACEHOLDER)
    expect(body("de", "faq", empty)).not.toMatch(/undefined|NaN|\bnull\b/)
  })
  it("FAQ covers every customer topic in both locales (B143-05)", () => {
    const topics: Record<"nl" | "de", RegExp[]> = {
      nl: [
        /Levertijd/,
        /Verzendkosten/,
        /herroep/i,
        /Terugbetaling/,
        /Betalen/,
        /Contact/,
      ],
      de: [
        /Lieferzeit/,
        /Versandkosten/,
        /Widerruf/i,
        /Erstattung/,
        /Bezahlen/,
        /Kontakt/,
      ],
    }
    for (const l of ["nl", "de"] as const) {
      const headings = legalDoc(l, "faq", full)
        .sections.map((s) => s.heading)
        .join("\n")
      for (const re of topics[l]) expect(headings).toMatch(re)
    }
  })
  it("refund timing and withdrawal period are identical in FAQ and returns (no new promises)", () => {
    for (const l of ["nl", "de"] as const) {
      const faq = body(l, "faq")
      const ret = body(l, "returns")
      expect(faq).toMatch(/14/)
      expect(ret).toMatch(/14/)
      expect(faq + ret).not.toMatch(/\b(?:7|10|30) (?:dagen|Tage)\b/)
    }
    expect(body("nl", "faq")).toMatch(
      /binnen 14 dagen na ontvangst van je herroeping/
    )
    expect(body("de", "faq")).toMatch(
      /spätestens 14 Tage nach Eingang deines Widerrufs/
    )
  })
  it("state the 14 day period and address German readers with du", () => {
    expect(body("nl", "returns")).toMatch(/14 dagen/)
    expect(body("de", "returns")).toMatch(/14 Tage/)
    expect(body("de", "faq") + body("de", "returns")).not.toMatch(
      /\bSie\b|\bIhre?[mnrs]?\b/
    )
  })
})
