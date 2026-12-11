import { labelFor } from ".."

describe("labelFor", () => {
  it("is actual only for counts, revenue and entered invoices", () => {
    expect(labelFor({ reasons: [], settled: true, inputs: [] })).toBe("actual")
    expect(labelFor({ reasons: [], settled: true, inputs: ["actual"] })).toBe(
      "actual"
    )
  })

  it("is estimated when a cost is assumed or supplier-reported", () => {
    expect(
      labelFor({ reasons: [], settled: true, inputs: ["actual", "estimated"] })
    ).toBe("estimated")
  })

  it("is delayed while not settled, ahead of estimated", () => {
    expect(
      labelFor({ reasons: [], settled: false, inputs: ["estimated"] })
    ).toBe("delayed")
    expect(labelFor({ reasons: [], settled: true, inputs: ["delayed"] })).toBe(
      "delayed"
    )
  })

  it("is incomplete when anything is missing, ahead of everything", () => {
    expect(
      labelFor({
        reasons: ["shipping_cost_missing"],
        settled: false,
        inputs: ["estimated"],
      })
    ).toBe("incomplete")
    expect(
      labelFor({ reasons: [], settled: true, inputs: ["incomplete"] })
    ).toBe("incomplete")
  })
})
