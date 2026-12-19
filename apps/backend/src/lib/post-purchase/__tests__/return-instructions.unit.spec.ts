import {
  addressLines,
  instructionsFrom,
  rejectionText,
  rmaReference,
} from "../return-instructions"
import { returnInfoSchema } from "../../../modules/supplier/schema"
import { renderCustomerEmail } from "../../../modules/notifications/templates/customer"

const info = {
  name: "Retour BV",
  address_line1: "Magazijnweg 7",
  postal_code: "1000 AA",
  city: "Amsterdam",
  country_code: "NL",
}
const opts = { envLabel: "TEST", supportContact: "help@example.test" } as any

describe("return instructions (B169-09)", () => {
  it("is known only when every supplier has an address", () => {
    expect(instructionsFrom([{ id: "a", return_info: info }]).status).toBe(
      "known"
    )
    expect(
      instructionsFrom([{ id: "a", return_info: info }, { id: "b" }]).status
    ).toBe("missing")
    expect(instructionsFrom([]).status).toBe("missing")
  })

  it("formats address lines and validates the config strictly", () => {
    expect(addressLines({ ...info, note: "Mark the parcel" })).toEqual([
      "Retour BV",
      "Magazijnweg 7",
      "1000 AA Amsterdam",
      "NL",
      "Mark the parcel",
    ])
    expect(returnInfoSchema.safeParse(info).success).toBe(true)
    expect(
      returnInfoSchema.safeParse({ ...info, country_code: "nl" }).success
    ).toBe(false)
    expect(returnInfoSchema.safeParse({ ...info, extra: 1 }).success).toBe(
      false
    )
  })

  it("B174-07: contact and RMA reference validate and show in the address block", () => {
    const full = {
      ...info,
      contact: "returns@supplier.example",
      rma_reference_pattern: "RMA-{order}-{return}",
    }
    expect(returnInfoSchema.safeParse(full).success).toBe(true)
    expect(
      returnInfoSchema.safeParse({ ...info, contact: "+31 20 123 4567" }).success
    ).toBe(true)
    for (const bad of [
      { contact: "no way" },
      { rma_reference_pattern: "RMA-fixed" },
      { rma_reference_pattern: "RMA-{order}-{evil}" },
      { rma_reference_pattern: "RMA-{order}<script>" },
    ])
      expect(returnInfoSchema.safeParse({ ...info, ...bad }).success).toBe(false)
    expect(addressLines(full, { order: 5, return: "pprtn_1" })).toEqual([
      "Retour BV",
      "Magazijnweg 7",
      "1000 AA Amsterdam",
      "NL",
      "returns@supplier.example",
      "RMA-5-pprtn_1",
    ])
    expect(rmaReference("RMA-{order}", {})).toBeNull()
    expect(addressLines(full)).not.toContain("RMA-{order}-{return}")
  })

  it("only known reason codes become customer text, in the customer's language", () => {
    expect(rejectionText("outside_window", "de-DE")).toContain("Rückgabefrist")
    expect(rejectionText("outside_window", "nl-NL")).toContain("retourtermijn")
    expect(rejectionText("internal_fraud_note", "nl-NL")).toBeNull()
    expect(rejectionText(null, "nl-NL")).toBeNull()
  })

  it.each(["nl-NL", "de-DE"] as const)(
    "approval mail %s shows the address, or says steps follow",
    (locale) => {
      const withAddr = renderCustomerEmail(
        "return-approved",
        { locale, display_id: 5, return_addresses: [addressLines(info)] },
        opts
      )
      expect(withAddr.text).toContain("Magazijnweg 7")
      const without = renderCustomerEmail(
        "return-approved",
        { locale, display_id: 5 },
        opts
      )
      expect(without.text).not.toContain("Magazijnweg")
      expect(without.text).toMatch(/apart|separat/)
    }
  )
})
