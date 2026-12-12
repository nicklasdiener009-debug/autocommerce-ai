import { describe, expect, it } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { isLegalPage, legalCopy, legalPages } from "@/lib/legal"

describe("legal pages", () => {
  it("accepts only known slugs", () => {
    expect(isLegalPage("terms")).toBe(true)
    expect(isLegalPage("nope")).toBe(false)
  })
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)("%s: every page is a visible placeholder", (_l, dict) => {
    for (const page of legalPages) {
      const { title, body } = legalCopy(dict, page)
      expect(title).toBeTruthy()
      expect(body).toMatch(/^\[PLA(CE|TZ)/)
    }
  })
})
