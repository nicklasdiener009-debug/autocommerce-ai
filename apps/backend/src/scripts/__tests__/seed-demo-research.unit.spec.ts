import { qualityComponents, SEED_QUALITY_SCORES } from "../seed-demo-research"

describe("seed research quality components", () => {
  const earned = (score: number) =>
    qualityComponents(score).reduce(
      (n, c) => n + (c.result === "pass" ? 2 : c.result === "partial" ? 1 : 0),
      0
    )
  it("earn half-points in proportion to the stored score", () => {
    expect(earned(92)).toBe(9)
    expect(earned(100)).toBe(10)
    expect(earned(33)).toBe(3)
  })
  it("gives the seeded scores different data quality", () => {
    expect(new Set(SEED_QUALITY_SCORES.map(earned)).size).toBeGreaterThan(4)
  })
})
