import { ANON, anonymiseReply } from "../anonymise"

describe("anonymiseReply (B124-07 G2)", () => {
  it.each([
    [
      "Beste Jan Jansen,\nUw bestelling",
      "Beste [name removed],\nUw bestelling",
    ],
    ["Hoi Anna!\nTop", "Hoi [name removed]!\nTop"],
    [
      "Sehr geehrte Frau Müller,\nDanke",
      "Sehr geehrte Frau [name removed],\nDanke",
    ],
    ["Guten Tag Herr Schmidt,", "Guten Tag Herr [name removed],"],
    ["Dear Erik de Vries,", "Dear [name removed],"],
  ])("removes the recipient after a greeting: %j", (inp, out) => {
    expect(anonymiseReply(inp)).toBe(out)
  })

  it("replaces e-mail, phone, IBAN, postcode and street lines", () => {
    const body =
      "Mail jan.j@example.test or call 06-12345678 / +49 151 2345 6789. Refund to NL91 ABNA 0417 1643 00. Address: Damstraat 5-2, 1012 JM Amsterdam; Hauptstraße 17b, 10115 Berlin."
    expect(anonymiseReply(body)).toBe(
      `Mail ${ANON.email} or call ${ANON.phone} / ${ANON.phone}. Refund to ${ANON.iban}. Address: ${ANON.address}, ${ANON.postcode} Amsterdam; ${ANON.address}, 10115 Berlin.`
    )
  })

  it("replaces the requester's own addresses case-insensitively", () => {
    expect(
      anonymiseReply("we wrote to ME@Example.TEST", ["me@example.test"])
    ).toBe(`we wrote to ${ANON.email}`)
  })

  it("keeps order numbers, dates, amounts, tracking prose and plain text", () => {
    const body =
      "Order #10234 of 12-12-2026 (EUR 49,95) ships in 2 days. During 3 days the parcel is onderweg 2 dagen. Hallo,\nThanks"
    expect(anonymiseReply(body)).toBe(body)
  })

  it("is idempotent (a second pass changes nothing)", () => {
    const once = anonymiseReply(
      "Beste Piet,\nBel 0612345678, mail p@x.nl, Kalverstraat 1, 1012 NX."
    )
    expect(once).not.toContain("Piet")
    expect(anonymiseReply(once)).toBe(once)
  })
})
