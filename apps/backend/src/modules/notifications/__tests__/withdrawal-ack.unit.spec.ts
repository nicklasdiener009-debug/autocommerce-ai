import { WITHDRAWAL_RECEIVED, renderCustomerEmail } from "../templates/customer"

/** B162-04a: § 356a(4) BGB / Art. 11a(3) CRD acknowledgement content. */
const opts = { envLabel: "TEST", supportContact: "help@example.test" }
const data = (locale: "nl-NL" | "de-DE") => ({
  locale,
  display_id: 7,
  withdrawal: {
    name: "Test Person",
    received_at: "2026-12-19T04:01:00.000Z",
    items: ["2 x Mug (Blue)", "1 x Plate"],
    return_address: "Teststraat 1, 1234 AB Teststad",
  },
})

describe("withdrawal acknowledgement e-mail", () => {
  it("de states content, date and time of receipt and the return address", () => {
    const r = renderCustomerEmail(WITHDRAWAL_RECEIVED, data("de-DE"), opts)
    expect(r.subject).toContain("Eingangsbestätigung deines Widerrufs (#7)")
    for (const body of [r.text, r.html]) {
      expect(body).toContain("19. Dezember 2026")
      expect(body).toContain("05:01")
      expect(body).toContain("Test Person")
      expect(body).toContain("2 x Mug (Blue); 1 x Plate")
      expect(body).toContain("Teststraat 1, 1234 AB Teststad")
    }
  })
  it("nl states content, date and time of receipt", () => {
    const r = renderCustomerEmail(WITHDRAWAL_RECEIVED, data("nl-NL"), opts)
    expect(r.subject).toContain("Ontvangstbevestiging van je herroeping (#7)")
    expect(r.text).toContain("19 december 2026")
    expect(r.text).toContain("05:01")
    expect(r.text).toContain("herroept de overeenkomst voor bestelling #7")
  })
  it("escapes the consumer's name in html", () => {
    const d = data("nl-NL")
    d.withdrawal.name = "A&B"
    expect(renderCustomerEmail(WITHDRAWAL_RECEIVED, d, opts).html).toContain(
      "A&amp;B"
    )
  })
})
