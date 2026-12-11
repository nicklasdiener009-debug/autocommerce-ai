import fc from "fast-check"
import {
  bpToPercent,
  currencyExponent,
  describeRequest,
  formatDateTime,
  formatMinor,
  freshness,
  isSimulated,
  labelOf,
  minorToDecimal,
  prettyJson,
} from "../ac-format"

describe("ac-format", () => {
  it("marks every simulation field as SIMULATED (contract 1.3)", () => {
    for (const k of [
      "kind",
      "connector_kind",
      "source",
      "mode",
      "effect_mode",
    ]) {
      expect(isSimulated({ [k]: "simulation" })).toBe(true)
      expect(labelOf({ [k]: "simulation", label: "actual" })).toBe("simulated")
    }
    expect(isSimulated({ kind: "live" })).toBe(false)
    expect(isSimulated(null)).toBe(false)
    expect(isSimulated("simulation")).toBe(false)
  })

  it("shows a record's own label as it is, else the fallback", () => {
    expect(labelOf({ label: "estimated" })).toBe("estimated")
    expect(labelOf({ label: "made_up" })).toBe("actual")
    expect(labelOf({}, "pending")).toBe("pending")
    expect(labelOf(null, "unknown")).toBe("unknown")
  })

  it("converts minor units without floating point", () => {
    expect(minorToDecimal(12345, "eur")).toBe("123.45")
    expect(minorToDecimal(-5, "eur")).toBe("-0.05")
    expect(minorToDecimal(0, "eur")).toBe("0.00")
    expect(minorToDecimal(500, "jpy")).toBe("500")
    expect(minorToDecimal(1234, "kwd")).toBe("1.234")
    expect(minorToDecimal(Number.MAX_SAFE_INTEGER, "eur")).toBe(
      "90071992547409.91"
    )
    expect(() => minorToDecimal(1.5, "eur")).toThrow()
    expect(currencyExponent("EUR")).toBe(2)
    expect(currencyExponent("zzz-invalid")).toBe(2)
  })

  it("round-trips every safe integer (property)", () => {
    fc.assert(
      fc.property(
        fc.maxSafeInteger(),
        fc.constantFrom("eur", "usd", "jpy", "kwd"),
        (n, c) => {
          const s = minorToDecimal(n, c)
          return BigInt(s.replace(".", "")) === BigInt(n)
        }
      )
    )
  })

  it("formats money for display and refuses bad input", () => {
    expect(formatMinor(12345, "eur", "en")).toBe("€123.45")
    expect(formatMinor(12345, "eur", "de")).toMatch(/123,45/)
    expect(formatMinor(12345, "eur", "nl")).toMatch(/123,45/)
    expect(formatMinor(null, "eur")).toBe("—")
    expect(formatMinor(100, null)).toBe("—")
    expect(formatMinor(1.5, "eur")).toBe("—")
    expect(formatMinor(100, "euro")).toBe("—")
    expect(formatMinor(Number.MAX_SAFE_INTEGER, "eur", "en")).toBe(
      "€90,071,992,547,409.91"
    )
    expect(formatMinor(100, "xyz", "en")).toMatch(/1\.00/)
  })

  it("formats basis points with integers", () => {
    expect(bpToPercent(10000)).toBe("100.00 %")
    expect(bpToPercent(5)).toBe("0.05 %")
    expect(bpToPercent(-250)).toBe("-2.50 %")
    expect(bpToPercent(0.5)).toBe("—")
  })

  it("freshness flags old reads as stale", () => {
    const now = Date.parse("2026-12-11T12:00:00Z")
    expect(freshness(now - 10_000, now)).toEqual({ seconds: 10, stale: false })
    expect(freshness("2026-12-11T11:50:00Z", now)).toEqual({
      seconds: 600,
      stale: true,
    })
    expect(freshness(new Date(now + 5000), new Date(now))).toEqual({
      seconds: 0,
      stale: false,
    })
    expect(freshness(0, now).stale).toBe(true)
    expect(freshness("nope", now).stale).toBe(true)
    expect(freshness(now - 60_000, now, 30).stale).toBe(true)
  })

  it("formats dates and refuses non-dates", () => {
    expect(formatDateTime("2026-12-11T12:00:00Z", "en")).toMatch(/2026/)
    expect(formatDateTime(new Date("2026-12-11T12:00:00Z"), "de")).toMatch(
      /2026/
    )
    expect(formatDateTime("x")).toBe("—")
    expect(formatDateTime(5)).toBe("—")
  })

  it("describes the exact request a control sends", () => {
    expect(
      describeRequest({
        method: "POST",
        path: "/admin/ac/support/cases/c1/drafts/m1/reject",
        body: { reason: "inaccurate" },
        headers: { "x-ac-store-id": "sc_1" },
      })
    ).toBe(
      'POST /admin/ac/support/cases/c1/drafts/m1/reject\nx-ac-store-id: sc_1\n{\n  "reason": "inaccurate"\n}'
    )
    expect(
      describeRequest({
        method: "GET",
        path: "/admin/ac/x",
        query: { a: 1, b: undefined, c: "" },
      })
    ).toBe("GET /admin/ac/x?a=1")
    expect(describeRequest({ method: "POST", path: "/admin/ac/x" })).toBe(
      "POST /admin/ac/x\n{}"
    )
  })

  it("pretty-prints redacted params and survives cycles", () => {
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(prettyJson(undefined)).toBe("{}")
    const c: Record<string, unknown> = {}
    c.self = c
    expect(prettyJson(c)).toBe("{}")
  })
})
