import { readFileSync } from "node:fs"
import { join } from "node:path"
import { findProhibited } from "../draft"

/** B166-01: docs/support/macros.md holds nl/de/en macros; they follow the draft rules. */
const FILE = join(__dirname, "../../../../../../docs/support/macros.md")
const text = readFileSync(FILE, "utf8")

type Macros = Record<string, Record<string, string>>
function parse(): Macros {
  const out: Macros = {}
  let id = ""
  let lang = ""
  for (const line of text.split("\n")) {
    const m2 = /^## (\S+)$/.exec(line)
    const m3 = /^### (nl|de|en)$/.exec(line)
    if (m2) {
      id = m2[1]
      lang = ""
      out[id] = {}
    } else if (m3 && id) {
      lang = m3[1]
      out[id][lang] = ""
    } else if (id && lang) out[id][lang] += line + "\n"
  }
  return out
}
const macros = parse()
const PII = /@|\bhttps?:|\+?\d[\d ()-]{6,}|\bscase_|\bsord_|\border_[a-z0-9]/i

describe("support FAQ macros (docs/support/macros.md)", () => {
  it("has the expected macros", () => {
    expect(Object.keys(macros)).toEqual([
      "shipping-cost",
      "delivery-time",
      "order-status-link",
      "cancel-request",
      "return-how",
      "refund-timing",
      "damaged-or-wrong",
      "payment-methods",
      "privacy-request",
      "verify-identity",
    ])
  })

  for (const [id, langs] of Object.entries(macros)) {
    it(`${id}: nl, de and en exist, no promise, no PII, register kept`, () => {
      expect(Object.keys(langs).sort()).toEqual(["de", "en", "nl"])
      for (const [lang, body] of Object.entries(langs)) {
        expect(body.trim().length).toBeGreaterThan(40)
        const clean = body.replace(/\{\{\w+\}\}/g, "")
        expect(findProhibited(clean)).toEqual([])
        expect(clean).not.toMatch(PII)
        if (lang === "de")
          expect(clean).not.toMatch(/\b(Sie|Ihre[nrms]?|Ihr)\b/)
        if (lang === "nl") expect(clean).not.toMatch(/\b(u|uw)\b/i)
      }
    })
  }

  it("uses only known fields", () => {
    const known = new Set([
      "seller_email",
      "return_address",
      "delivery_days",
      "site",
      "name",
      "order_number",
    ])
    for (const m of text.matchAll(/\{\{(\w+)\}\}/g)) {
      expect([m[1], known.has(m[1])]).toEqual([m[1], true])
    }
  })

  it("states the rates from the single rate source", () => {
    expect(macros["shipping-cost"].nl).toContain("4,95")
    expect(macros["shipping-cost"].de).toContain("5,95")
    expect(macros["shipping-cost"].en).toContain("4.95")
    expect(macros["shipping-cost"].en).toContain("5.95")
  })
})
