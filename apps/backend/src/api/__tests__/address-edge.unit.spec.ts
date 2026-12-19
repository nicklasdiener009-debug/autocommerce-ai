import { addressProblem, postalCodeValid } from "../store/ac/validation"

const base = {
  first_name: "Zoë",
  last_name: "O’Brien-Müller",
  address_1: "Hauptstraße 12/3",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}
const bad = (a: object, c = "de") =>
  addressProblem({ ...base, ...a }, c)?.code ?? null

describe("postcodes", () => {
  it.each([
    ["nl", "1011AB", true],
    ["nl", "1011 ab", true],
    ["nl", "0123 AB", false],
    ["nl", "1011 A", false],
    ["nl", "10111", false],
    ["de", "01067", true],
    ["de", "1067", false],
    ["de", "010670", false],
    ["de", "1011 AB", false],
    ["be", "1000", true],
    ["be", "9992", true],
    ["be", "0999", false],
    ["be", "10000", false],
    ["fr", "75001", true],
    ["fr", "7501", false],
    ["fr", "2A004", false],
    ["at", "1010", false],
  ])("%s %p -> %p", (c, p, ok) => expect(postalCodeValid(c, p)).toBe(ok))
  it("trims surrounding whitespace", () => {
    expect(postalCodeValid("de", " 10115 ")).toBe(true)
  })
})

describe("address edge cases", () => {
  it("accepts unicode names, apostrophes and slashes", () => {
    expect(addressProblem(base, "de")).toBeNull()
    expect(bad({ first_name: "Łukasz", city: "Köln" })).toBeNull()
    expect(bad({ last_name: "李" })).toBeNull()
  })
  it("accepts a line of exactly 200 and refuses 201 characters", () => {
    expect(bad({ address_1: "a".repeat(200) })).toBeNull()
    expect(bad({ address_1: "a".repeat(201) })).toBe("invalid_address")
    expect(bad({ address_2: "b".repeat(201) })).toBe("invalid_address")
  })
  it("refuses control characters, markup and emoji", () => {
    expect(bad({ address_1: "Str 1\nX" })).toBe("invalid_address")
    expect(bad({ address_1: "<script>" })).toBe("invalid_address")
    expect(bad({ city: "Berlin 😀" })).toBe("invalid_address")
    expect(bad({ first_name: "A\u0000" })).toBe("invalid_address")
  })
  it("treats whitespace-only fields as missing; address_2 may be empty or null", () => {
    expect(bad({ address_1: "   " })).toBe("missing_field")
    expect(bad({ address_2: "" })).toBeNull()
    expect(bad({ address_2: null })).toBeNull()
  })
  it("PO boxes (Postfach, Postbus, Packstation) pass as plain lines (decision: accepted, carrier rules are an owner item)", () => {
    expect(bad({ address_1: "Postfach 1234" })).toBeNull()
    expect(bad({ address_1: "Packstation 123" })).toBeNull()
    expect(
      addressProblem(
        {
          ...base,
          address_1: "Postbus 123",
          postal_code: "1011 AB",
          country_code: "nl",
        },
        "nl"
      )
    ).toBeNull()
  })
  it("country must match the market and be present", () => {
    expect(bad({ country_code: "nl" })).toBe("unsupported_country")
    expect(bad({ country_code: "NL" })).toBe("unsupported_country")
    expect(bad({ country_code: "" })).toBe("missing_field")
  })
})
