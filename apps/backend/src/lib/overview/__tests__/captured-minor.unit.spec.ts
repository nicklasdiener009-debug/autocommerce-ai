import { capturedMinor } from "../medusa"

const order = (payments: any[], currency = "eur") => ({
  created_at: "2026-12-10T10:00:00Z",
  currency_code: currency,
  payment_collections: [{ payments }],
})
const pay = (amounts: unknown[], currency?: string) => ({
  currency_code: currency,
  captures: amounts.map((amount) => ({ amount })),
})

describe("capturedMinor (money: never mixes currencies or guesses)", () => {
  it("sums captures of all payments in minor units", () => {
    expect(
      capturedMinor(order([pay(["10.50", 5]), pay(["0.05"])]), "EUR")
    ).toBe(1555)
  })
  it("no payments is 0, not unknown", () => {
    expect(capturedMinor(order([]), "eur")).toBe(0)
    expect(
      capturedMinor({ created_at: "x", payment_collections: null }, "eur")
    ).toBe(0)
  })
  it("another currency makes the whole order unknown (M3)", () => {
    expect(capturedMinor(order([pay(["10"], "usd")]), "eur")).toBeNull()
  })
  it("a payment without any currency is unknown", () => {
    expect(
      capturedMinor(
        { created_at: "x", payment_collections: [{ payments: [pay(["1"])] }] },
        "eur"
      )
    ).toBeNull()
  })
  it("falls back to the order currency when the payment has none", () => {
    expect(capturedMinor(order([pay(["2"])]), "eur")).toBe(200)
  })
  it("an unreadable capture makes it unknown", () => {
    expect(capturedMinor(order([pay(["abc"])]), "eur")).toBeNull()
    expect(capturedMinor(order([pay([undefined])]), "eur")).toBeNull()
    expect(capturedMinor(order([pay(["1.234"])]), "eur")).toBeNull()
  })
})
