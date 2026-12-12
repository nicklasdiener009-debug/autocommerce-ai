import { canonicaliseEmail, isEmailTwin } from "../canonical"
import { emailHash, normaliseEmail } from "../../support-intake/email"

describe("canonicaliseEmail", () => {
  it("folds case, outer spaces, full-width and invisible characters", () => {
    expect(canonicaliseEmail("  VICTIM@Example.TEST ")).toBe(
      "victim@example.test"
    )
    expect(canonicaliseEmail("ｖictim@example.test")).toBe(
      "victim@example.test"
    )
    expect(canonicaliseEmail("vic​tim@example.test")).toBe(
      "victim@example.test"
    )
    expect(canonicaliseEmail("vic­tim@example.test")).toBe(
      "victim@example.test"
    )
  })
  it("trims NBSP and ideographic space at the ends and refuses them inside", () => {
    expect(canonicaliseEmail(" victim@example.test　")).toBe(
      "victim@example.test"
    )
    expect(canonicaliseEmail("vic tim@example.test")).toBeNull()
    expect(canonicaliseEmail("vic　tim@example.test")).toBeNull()
  })
  it("allows Latin diacritics and punycodes the domain", () => {
    expect(canonicaliseEmail("Jürgen@Example.test")).toBe("jürgen@example.test")
    expect(canonicaliseEmail("info@müller-bau.de")).toBe(
      "info@xn--mller-bau-q9a.de"
    )
    expect(canonicaliseEmail("info@bäckerei.nl")).toMatch(/^info@xn--.*\.nl$/)
    // NFC and NFD spellings of ü give one address
    expect(canonicaliseEmail("jürgen@example.test")).toBe(
      canonicaliseEmail("jürgen@example.test")
    )
  })
  it("refuses Cyrillic/Greek look-alikes, also mixed with Latin", () => {
    expect(canonicaliseEmail("viсtim@example.test")).toBeNull()
    expect(canonicaliseEmail("victim@еxample.test")).toBeNull()
    expect(canonicaliseEmail("οwner@example.test")).toBeNull()
    expect(canonicaliseEmail(42)).toBeNull()
    expect(canonicaliseEmail("no-at-sign")).toBeNull()
  })
  it("flags twins but not case, spacing or umlaut/IDN spelling", () => {
    expect(isEmailTwin(" Victim@Example.test ")).toBe(false)
    expect(isEmailTwin("jürgen@müller-bau.de")).toBe(false)
    expect(isEmailTwin("vic​tim@example.test")).toBe(true)
    expect(isEmailTwin("ｖictim@example.test")).toBe(true)
    expect(isEmailTwin("viсtim@example.test")).toBe(true)
  })
})

describe("support-intake hashing uses the canonical form (privacy-request matching)", () => {
  const env = { SUPPORT_EMAIL_HASH_KEY: "k".repeat(32) }
  it("twins hash like the plain address", () => {
    const plain = emailHash("victim@example.test", env)
    expect(emailHash(" Vic​tim@example.test　", env)).toBe(plain)
    expect(emailHash("ｖictim@example.test", env)).toBe(plain)
  })
  it("fails closed instead of hashing a weaker form", () => {
    expect(() => normaliseEmail("viсtim@example.test")).toThrow()
    expect(() => emailHash("viсtim@example.test", env)).toThrow()
  })
})
