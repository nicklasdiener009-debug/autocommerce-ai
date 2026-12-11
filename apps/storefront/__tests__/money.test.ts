import { describe, expect, it } from "vitest"
import { formatMoney } from "@/lib/money"

const normalise = (value: string | null) => value?.replace(/ | /g, " ")

describe("formatMoney", () => {
  it("formats EUR for the Dutch and German markets", () => {
    expect(normalise(formatMoney(19.99, "eur", "nl"))).toBe("€ 19,99")
    expect(normalise(formatMoney(19.99, "eur", "de"))).toBe("19,99 €")
    expect(normalise(formatMoney(1234.5, "EUR", "de"))).toBe("1.234,50 €")
    expect(normalise(formatMoney(0, "eur", "nl"))).toBe("€ 0,00")
  })

  it("accepts BigNumber-style numeric strings without changing the value", () => {
    expect(normalise(formatMoney("25.01", "eur", "nl"))).toBe("€ 25,01")
  })

  it.each(["ABC", "USD"])("rejects unsupported currency %s", (code) => {
    expect(formatMoney(10, code, "nl")).toBeNull()
  })

  it("returns null instead of guessing for missing values", () => {
    expect(formatMoney("   ", "eur", "nl")).toBeNull()
    expect(formatMoney(10, "EURO", "nl")).toBeNull()
    expect(formatMoney(null, "eur", "nl")).toBeNull()
    expect(formatMoney(undefined, "eur", "nl")).toBeNull()
    expect(formatMoney("abc", "eur", "nl")).toBeNull()
    expect(formatMoney(10, null, "nl")).toBeNull()
  })
})
