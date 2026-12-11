import { poissonRange } from ".."
import { approxPoissonRange, EXACT_UP_TO, exactPoissonRange } from "../poisson"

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

  it("uses the exact sum up to 1000 and Wilson-Hilferty above", () => {
    expect(EXACT_UP_TO).toBe(1000)
    expect(poissonRange(1000)).toEqual(exactPoissonRange(1000))
    expect(poissonRange(1001)).toEqual(approxPoissonRange(1001))
  })

  it("keeps the approximation within 0.1 of the exact value at n = 1000", () => {
    const exact = exactPoissonRange(1000)
    const approx = approxPoissonRange(1000)
    expect(Math.abs(approx.low - exact.low)).toBeLessThan(0.1)
    expect(Math.abs(approx.high - exact.high)).toBeLessThan(0.1)
  })

  it("stays fast and sensible up to n = 1e9", () => {
    const started = Date.now()
    for (const n of [1001, 10 ** 6, 10 ** 9]) {
      const r = poissonRange(n)
      expect(r.low).toBeLessThan(n)
      expect(r.high).toBeGreaterThan(n)
      // about n +/- 1.96 sqrt(n)
      expect(r.high - r.low).toBeCloseTo(2 * 1.96 * Math.sqrt(n), -1)
    }
    expect(Date.now() - started).toBeLessThan(100)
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
