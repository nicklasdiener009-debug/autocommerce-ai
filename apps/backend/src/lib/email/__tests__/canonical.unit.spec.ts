import { canonicaliseEmail, isEmailTwin } from "../canonical"

describe("canonicaliseEmail", () => {
  it("folds case, outer spaces, full-width and invisible characters", () => {
    expect(canonicaliseEmail("  VICTIM@Example.TEST ")).toBe("victim@example.test")
    expect(canonicaliseEmail("ｖictim@example.test")).toBe("victim@example.test")
    expect(canonicaliseEmail("vic​tim@example.test")).toBe("victim@example.test")
    expect(canonicaliseEmail("vic­tim@example.test")).toBe("victim@example.test")
  })
  it("refuses look-alike scripts and non-strings", () => {
    expect(canonicaliseEmail("viсtim@example.test")).toBeNull()
    expect(canonicaliseEmail(42)).toBeNull()
  })
  it("flags twins but not plain case or spacing", () => {
    expect(isEmailTwin(" Victim@Example.test ")).toBe(false)
    expect(isEmailTwin("vic​tim@example.test")).toBe(true)
    expect(isEmailTwin("ｖictim@example.test")).toBe(true)
  })
})
