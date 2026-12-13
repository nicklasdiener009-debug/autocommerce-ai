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
  LEGAL_SELLER_KVK: "00000000",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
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
    // KvK and VAT ID are required (decision 2026-12-13): either missing
    // keeps the incomplete note on although the imprint would render.
    const base = {
      LEGAL_SELLER_NAME: "a",
      LEGAL_SELLER_ADDRESS: "b",
      LEGAL_SELLER_EMAIL: "c",
      LEGAL_SELLER_KVK: "1",
      LEGAL_SELLER_VAT_ID: "2",
      LEGAL_DELIVERY_DAYS: "2-4",
    }
    expect(readSeller(base).incomplete).toBe(false)
    expect(readSeller({ ...base, LEGAL_SELLER_KVK: "" }).incomplete).toBe(true)
    expect(readSeller({ ...base, LEGAL_SELLER_VAT_ID: " " }).incomplete).toBe(
      true
    )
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
