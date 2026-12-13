import {
  TERMS_METADATA_KEY,
  buildTermsRecord,
  termsVersion,
  withTermsRecord,
} from "../terms-record"

describe("terms record", () => {
  const now = new Date("2026-12-13T10:00:00Z")
  it("stamps version, time and locale", () => {
    const r = buildTermsRecord({ TERMS_VERSION: "2026-12-1" } as any, "nl-NL", now)
    expect(r).toEqual({ version: "2026-12-1", accepted_at: now.toISOString(), locale: "nl-NL" })
  })
  it("falls back to unversioned on missing or odd version", () => {
    expect(termsVersion({} as any)).toBe("unversioned")
    expect(termsVersion({ TERMS_VERSION: "a b<" } as any)).toBe("unversioned")
  })
  it("keeps existing metadata and replaces an older record", () => {
    const old = { version: "x", accepted_at: "t", locale: "de-DE" }
    const rec = buildTermsRecord({} as any, "de-DE", now)
    const m = withTermsRecord({ keep: 1, [TERMS_METADATA_KEY]: old }, rec)
    expect(m.keep).toBe(1)
    expect(m[TERMS_METADATA_KEY]).toEqual(rec)
    expect(withTermsRecord(null, rec)).toEqual({ [TERMS_METADATA_KEY]: rec })
  })
  it("holds no personal data keys", () => {
    expect(Object.keys(buildTermsRecord({} as any, "nl-NL", now)).sort()).toEqual(["accepted_at", "locale", "version"])
  })
})
