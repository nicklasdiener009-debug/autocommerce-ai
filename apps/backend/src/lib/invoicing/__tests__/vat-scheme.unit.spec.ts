import { EU_COUNTRIES, ossFlag, vatSchemeFromEnv } from "../vat-scheme"

/**
 * B162-05 tax self-review (self-reviewed against official sources, not by an
 * accountant). OSS flag per buyer country; the scheme itself is the owner's
 * decision (DEC id=legal-tax), so an unset scheme never reads as registered.
 */
describe("vat scheme", () => {
  const env = (v?: string) =>
    ({ LEGAL_SELLER_VAT_SCHEME: v }) as unknown as NodeJS.ProcessEnv

  it("reads only the two known values, case-insensitively", () => {
    expect(vatSchemeFromEnv(env("oss_union"))).toBe("oss_union")
    expect(vatSchemeFromEnv(env(" OSS_UNION "))).toBe("oss_union")
    expect(vatSchemeFromEnv(env("none"))).toBe("none")
    expect(vatSchemeFromEnv(env())).toBeNull()
    expect(vatSchemeFromEnv(env(""))).toBeNull()
    expect(vatSchemeFromEnv(env("oss"))).toBeNull()
    expect(vatSchemeFromEnv(env("yes"))).toBeNull()
  })

  it("domestic sales are never OSS", () => {
    for (const s of ["oss_union", "none", null] as const) {
      expect(ossFlag("nl", "NL", s)).toBe("no")
      expect(ossFlag("DE", "de", s)).toBe("no")
    }
  })

  it("cross-border EU sales follow the scheme, undecided means review", () => {
    expect(ossFlag("DE", "NL", "oss_union")).toBe("yes")
    expect(ossFlag("DE", "NL", "none")).toBe("not_registered")
    expect(ossFlag("DE", "NL", null)).toBe("review")
  })

  it("a missing or non-EU seller country, or a non-EU buyer, is review", () => {
    expect(ossFlag("DE", "", "oss_union")).toBe("review")
    expect(ossFlag("DE", "GB", "oss_union")).toBe("review")
    expect(ossFlag("CH", "NL", "oss_union")).toBe("review")
    expect(ossFlag("NL", "", null)).toBe("review")
  })

  it("covers the 27 member states", () => {
    const iso = [...EU_COUNTRIES].filter((c) => c !== "EL")
    expect(iso).toHaveLength(27)
  })
})
