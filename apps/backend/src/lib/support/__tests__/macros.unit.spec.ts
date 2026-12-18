import { composeDraft, findProhibited } from "../draft"
import type { OrderFactsPort } from "../tools"
import { SUPPORT_CATEGORIES, SUPPORT_LANGUAGES } from "../types"
import { renderAck, type AckLocale } from "../../support-intake/templates"

/** B134-03(b): nl/de/en reply macros hold the policy line (no promises, no PII). */
const noPort: OrderFactsPort = {
  getOrderFacts: async () => {
    throw new Error("must not be called")
  },
}
const NOW = new Date("2026-12-11T12:00:00Z")
const PII = /@|\bhttps?:|\+?\d[\d ()-]{6,}|\bscase_|\bsord_|\border_[a-z0-9]/i

describe("support reply macros (all categories x languages)", () => {
  for (const language of SUPPORT_LANGUAGES) {
    for (const category of SUPPORT_CATEGORIES) {
      it(`${language}/${category}: no promise, no PII, informal register`, async () => {
        for (const escalated of [false, true]) {
          const d = await composeDraft({
            case: {
              store_id: "sc_a",
              market: null,
              language,
              category,
              verified_order_id: null,
            },
            knowledge: [],
            orderFacts: noPort,
            escalated,
            now: NOW,
          })
          expect(d.prohibited).toEqual([])
          expect(findProhibited(d.body)).toEqual([])
          expect(d.body).not.toMatch(PII)
          if (language === "de")
            expect(d.body).not.toMatch(/\b(Sie|Ihre[nrms]?|Ihr)\b/)
        }
      })
    }
  }
})

describe("acknowledgement macros", () => {
  const locales: AckLocale[] = ["nl-NL", "de-DE", "en"]
  it.each(locales)(
    "%s: no promise, refund, date or gendered noun",
    (locale) => {
      const q = renderAck(
        { locale, kind: "question", reference: "ref_1" },
        { envLabel: "TEST", supportContact: "support@example.test" }
      )
      expect(
        findProhibited(q.text.replace(/support@example\.test/, ""))
      ).toEqual([])
    }
  )
  it("keeps the informal register (de du, nl je)", () => {
    for (const [locale, bad] of [
      ["de-DE", /\b(Sie|Ihre[nrms]?|Ihr)\b/],
      ["nl-NL", /\b(u|uw)\b/i],
    ] as const) {
      const r = renderAck(
        {
          locale,
          kind: "privacy_request",
          reference: "ref_1",
          due_date: "2027-01-10",
        },
        { envLabel: "TEST", supportContact: "x" }
      )
      expect(r.text).not.toMatch(bad)
    }
  })
})
