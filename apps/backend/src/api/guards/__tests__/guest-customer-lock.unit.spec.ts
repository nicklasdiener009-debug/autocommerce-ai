import { guestCustomerLockKey } from "../guest-customer-lock"

describe("guestCustomerLockKey", () => {
  it("canonicalises case and spaces", () => {
    expect(guestCustomerLockKey({ email: "  Jan@Example.NL " })).toBe(
      "ac:guest-customer:jan@example.nl"
    )
  })
  it.each([{}, null, undefined, { email: 5 }, { email: "  " }])(
    "no key for %p",
    (b) => expect(guestCustomerLockKey(b)).toBeNull()
  )
})
