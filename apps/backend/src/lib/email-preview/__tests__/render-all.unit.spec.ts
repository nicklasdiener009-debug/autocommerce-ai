import { renderAllMails } from "../render-all"
import { CUSTOMER_TEMPLATES } from "../../../modules/notifications/templates/customer"

describe("renderAllMails", () => {
  const mails = renderAllMails()
  it("renders every template in nl and de with content", () => {
    const ids = new Set(mails.map((m) => m.id))
    for (const t of CUSTOMER_TEMPLATES) expect(ids.has(t)).toBe(true)
    expect(ids.has("order-confirmation")).toBe(true)
    expect(ids.has("support-ack-privacy_request")).toBe(true)
    for (const m of mails) {
      expect(m.subject.length).toBeGreaterThan(3)
      expect(m.html).toContain("<")
      expect(m.text.length).toBeGreaterThan(20)
    }
    expect(mails.filter((m) => m.locale === "nl-NL").length).toBe(
      mails.filter((m) => m.locale === "de-DE").length
    )
  })
  it("has no unresolved placeholders", () => {
    for (const m of mails)
      expect(`${m.subject}${m.text}${m.html}`).not.toMatch(/undefined|\[object|\{\{|NaN/)
  })
})
