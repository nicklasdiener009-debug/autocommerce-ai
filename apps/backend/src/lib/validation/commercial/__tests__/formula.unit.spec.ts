import { MedusaError } from "@medusajs/framework/utils"
import { contribution } from "../formula"

const base = {
  gross_price: 4840n,
  vat_bp: 2100n,
  net_cost: 1500n,
  shipping_cost: 500n,
  fee_bp: 200n,
  fee_fixed: 25n,
}

describe("contribution-v1 formula", () => {
  it("computes the NL fixture by hand", () => {
    // net = round_half_up(4840 * 10000 / 12100) = 48400000 / 12100 = 4000
    // fee = ceil(4840 * 200 / 10000) + 25 = ceil(96.8) + 25 = 97 + 25 = 122
    // contribution = 4000 - 1500 - 500 - 122 = 1878
    // margin = trunc(1878 * 10000 / 4000) = trunc(4695) = 4695
    expect(contribution(base)).toEqual({
      gross_price: "4840",
      vat_bp: "2100",
      net_price: "4000",
      net_cost: "1500",
      shipping_cost: "500",
      fee_bp: "200",
      fee_fixed: "25",
      payment_fee: "122",
      contribution: "1878",
      margin_bp: "4695",
    })
  })

  it("computes the DE fixture by hand", () => {
    // net = 4760 * 10000 / 11900 = 4000
    // fee = ceil(4760 * 200 / 10000) + 25 = ceil(95.2) + 25 = 96 + 25 = 121
    // contribution = 4000 - 1500 - 500 - 121 = 1879
    // margin = trunc(1879 * 10000 / 4000) = trunc(4697.5) = 4697
    const r = contribution({ ...base, gross_price: 4760n, vat_bp: 1900n })
    expect(r).toMatchObject({
      net_price: "4000",
      payment_fee: "121",
      contribution: "1879",
      margin_bp: "4697",
    })
  })

  it.each([
    // gross * 10000 / 20000 = gross / 2: 0.5 -> 1, 1.5 -> 2, 2.5 -> 3
    [1n, 10000n, "1"],
    [3n, 10000n, "2"],
    [5n, 10000n, "3"],
    // 2100: 3 -> 2.479 -> 2, 4 -> 3.306 -> 3, 6 -> 4.959 -> 5
    [3n, 2100n, "2"],
    [4n, 2100n, "3"],
    [6n, 2100n, "5"],
    // 1000 * 10000 / 12100 = 826.446 -> 826; 1001 -> 827.27 -> 827
    [1000n, 2100n, "826"],
    [1001n, 2100n, "827"],
  ])("rounds the net price half up (%s, %s)", (gross, vat, net) => {
    const r = contribution({ ...base, gross_price: gross, vat_bp: vat })
    expect(r.net_price).toBe(net)
  })

  it.each([
    [4840n, 200n, "97"], // 96.8 -> 97
    [5000n, 200n, "100"], // exactly 100
    [5001n, 200n, "101"], // 100.02 -> 101
    [1n, 1n, "1"], // 0.0001 -> 1
    [4840n, 0n, "0"], // no percentage fee
  ])("rounds the percentage fee up (%s, %s)", (gross, bp, fee) => {
    const r = contribution({
      ...base,
      gross_price: gross,
      fee_bp: bp,
      fee_fixed: 0n,
    })
    expect(r.payment_fee).toBe(fee)
  })

  it.each([
    [1999n, "1999"],
    [2000n, "2000"],
    [2999n, "2999"],
    [3000n, "3000"],
  ])("gives margin %s exactly when net price is 10000", (c, margin) => {
    // vat 0 -> net = gross = 10000; cost = 10000 - c; margin = c * 10000 / 10000
    const r = contribution({
      gross_price: 10000n,
      vat_bp: 0n,
      net_cost: 10000n - c,
      shipping_cost: 0n,
      fee_bp: 0n,
      fee_fixed: 0n,
    })
    expect(r.margin_bp).toBe(margin)
  })

  it("truncates the margin toward zero", () => {
    // net 4000, contribution 1 -> 2.5 -> 2 (not 3)
    const pos = contribution({
      ...base,
      net_cost: 3999n,
      shipping_cost: 0n,
      fee_bp: 0n,
      fee_fixed: 0n,
    })
    expect(pos.margin_bp).toBe("2")
    // contribution -1 -> -2.5 -> -2 (not -3)
    const neg = contribution({
      ...base,
      net_cost: 4001n,
      shipping_cost: 0n,
      fee_bp: 0n,
      fee_fixed: 0n,
    })
    expect(neg.contribution).toBe("-1")
    expect(neg.margin_bp).toBe("-2")
  })

  it("keeps a negative contribution visible when truncation gives 0", () => {
    // net 10083, contribution -1 -> -10000 / 10083 = -0.99 -> 0
    const r = contribution({
      gross_price: 12200n,
      vat_bp: 2100n,
      net_cost: 10084n,
      shipping_cost: 0n,
      fee_bp: 0n,
      fee_fixed: 0n,
    })
    expect(r.net_price).toBe("10083")
    expect(r.contribution).toBe("-1")
    expect(r.margin_bp).toBe("0")
  })

  it("handles amounts beyond the safe integer range", () => {
    const r = contribution({
      ...base,
      gross_price: 10n ** 20n,
      vat_bp: 0n,
      net_cost: 0n,
      shipping_cost: 0n,
      fee_bp: 0n,
      fee_fixed: 0n,
    })
    expect(r.net_price).toBe("100000000000000000000")
    expect(r.margin_bp).toBe("10000")
  })

  it.each([
    ["zero price", { gross_price: 0n }],
    ["negative price", { gross_price: -1n }],
    ["negative VAT", { vat_bp: -1n }],
    ["negative cost", { net_cost: -1n }],
    ["negative shipping", { shipping_cost: -1n }],
    ["negative fee", { fee_bp: -1n }],
    ["negative fixed fee", { fee_fixed: -1n }],
    ["net price rounding to 0", { gross_price: 1n, vat_bp: 100000n }],
  ])("rejects %s", (_name, patch) => {
    expect(() => contribution({ ...base, ...patch })).toThrow(MedusaError)
  })
})
