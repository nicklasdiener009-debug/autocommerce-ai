import {
  dropshipTransportFromEnv,
  EU_COUNTRIES,
  ossFlag,
  ossFlagForDispatch,
  vatSchemeFromEnv,
} from "../vat-scheme"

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

describe("ossFlagForDispatch (B178-02)", () => {
  const f = ossFlagForDispatch
  it("reads DROPSHIP_TRANSPORT_BY, anything else is undecided", () => {
    expect(
      dropshipTransportFromEnv({ DROPSHIP_TRANSPORT_BY: " Seller " })
    ).toBe("seller")
    expect(
      dropshipTransportFromEnv({ DROPSHIP_TRANSPORT_BY: "supplier" })
    ).toBe("supplier")
    expect(
      dropshipTransportFromEnv({ DROPSHIP_TRANSPORT_BY: "both" })
    ).toBeNull()
    expect(dropshipTransportFromEnv({})).toBeNull()
  })
  it("own stock (no or seller-country dispatch) is ossFlag", () => {
    for (const s of ["oss_union", "none", null] as const) {
      expect(f("DE", "NL", s, undefined, null)).toBe(ossFlag("DE", "NL", s))
      expect(f("DE", "NL", s, [], "supplier")).toBe(ossFlag("DE", "NL", s))
      expect(f("DE", "NL", s, ["NL", "nl"], "seller")).toBe(
        ossFlag("DE", "NL", s)
      )
    }
  })
  it("supplier in the seller's own state, buyer abroad (IR-W2-241 M1)", () => {
    expect(f("DE", "NL", "oss_union", ["NL"], "seller")).toBe("yes")
    expect(f("DE", "NL", "none", ["NL"], "seller")).toBe("not_registered")
    expect(f("DE", "NL", "oss_union", ["NL"], "supplier")).toBe(
      "local_registration"
    )
    expect(f("DE", "NL", "oss_union", ["NL"], null)).toBe("review")
    // Domestic buyer: domestic whatever the transport.
    for (const t of ["seller", "supplier", null] as const)
      expect(f("NL", "NL", "oss_union", ["NL"], t)).toBe("no")
  })
  it("dispatched and delivered in another member state: local registration", () => {
    for (const t of ["seller", "supplier", null] as const)
      expect(f("DE", "NL", "oss_union", ["DE"], t)).toBe("local_registration")
    expect(f("EL", "NL", "oss_union", ["GR"], null)).toBe("local_registration")
  })
  it("intra-EU dropship X->Y depends on who carries the transport", () => {
    expect(f("DE", "NL", "oss_union", ["FR"], null)).toBe("review")
    expect(f("DE", "NL", "oss_union", ["FR"], "seller")).toBe("yes")
    expect(f("DE", "NL", "none", ["FR"], "seller")).toBe("not_registered")
    expect(f("DE", "NL", null, ["FR"], "seller")).toBe("review")
    expect(f("DE", "NL", "oss_union", ["FR"], "supplier")).toBe(
      "local_registration"
    )
  })
  it("dropship into the seller's own state is domestic once transport is known", () => {
    expect(f("NL", "NL", "oss_union", ["DE"], "seller")).toBe("no")
    expect(f("NL", "NL", "oss_union", ["DE"], "supplier")).toBe("no")
    expect(f("NL", "NL", "oss_union", ["DE"], null)).toBe("review")
  })
  it("fails closed: unknown dispatch, non-EU parties, disagreeing lines", () => {
    expect(f("DE", "NL", "oss_union", [null], "seller")).toBe("review")
    expect(f("DE", "NL", "oss_union", [""], "seller")).toBe("review")
    expect(f("CH", "NL", "oss_union", ["NL"], "seller")).toBe("review")
    expect(f("DE", "", "oss_union", ["NL"], "seller")).toBe("review")
    expect(f("DE", "NL", "oss_union", ["NL", "DE"], "seller")).toBe("review")
  })
  it("goods from outside the EU are an import, not OSS Union", () => {
    expect(f("DE", "NL", "oss_union", ["CN"], "seller")).toBe("import_review")
    expect(f("DE", "NL", "oss_union", ["CN", "CN"], null)).toBe("import_review")
  })
})
