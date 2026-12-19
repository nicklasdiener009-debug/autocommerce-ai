import { passwordProblem } from "../password-policy"

describe("passwordProblem", () => {
  it.each([
    [undefined, "too_short"],
    ["", "too_short"],
    ["short1!", "too_short"],
    ["a".repeat(129), "too_long"],
    ["aaaaaaaaaaaaaaaa", "single_character"],
    ["abababababab", "single_character"],
    ["password1234", "common"],
    ["Welcome12345", "common"],
  ])("refuses %p as %s", (pw, why) => {
    expect(passwordProblem(pw)).toBe(why)
  })

  it("refuses a password containing the e-mail local part", () => {
    expect(passwordProblem("owner-nicklas-2026", "nicklas@example.com")).toBe(
      "contains_email"
    )
  })

  it("accepts long passphrases without composition rules", () => {
    expect(passwordProblem("correct horse battery staple")).toBeNull()
    expect(passwordProblem("xxxxxxxxxxxy")).toBe("single_character")
    expect(passwordProblem("k7#Qm2vL9pXz", "owner@example.com")).toBeNull()
  })
})
