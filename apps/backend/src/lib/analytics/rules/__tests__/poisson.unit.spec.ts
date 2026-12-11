import { poissonRange } from ".."

const round1 = (x: number) => Math.round(x * 10) / 10

describe("poissonRange", () => {
  it.each([
    [0, 0, 3.7],
    [10, 4.8, 18.4],
    [30, 20.2, 42.8],
  ])("matches the spike for n = %i", (n, low, high) => {
    const r = poissonRange(n)
    expect(round1(r.low)).toBe(low)
    expect(round1(r.high)).toBe(high)
  })

  it("matches published exact values to 3 decimals", () => {
    // Garwood: chi2(0.025, 2n)/2 and chi2(0.975, 2n + 2)/2
    const one = poissonRange(1)
    expect(one.low).toBeCloseTo(0.0253, 3)
    expect(one.high).toBeCloseTo(5.5716, 3)
    const five = poissonRange(5)
    expect(five.low).toBeCloseTo(1.6235, 3)
    expect(five.high).toBeCloseTo(11.6683, 3)
  })

  it("contains n and widens with n", () => {
    let last = 0
    for (const n of [1, 5, 30, 100, 500]) {
      const r = poissonRange(n)
      expect(r.low).toBeLessThan(n)
      expect(r.high).toBeGreaterThan(n)
      expect(r.high - r.low).toBeGreaterThan(last)
      last = r.high - r.low
    }
  })

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    "refuses %p",
    (n) => {
      expect(() => poissonRange(n)).toThrow(/non-negative integer/)
    }
  )
})
