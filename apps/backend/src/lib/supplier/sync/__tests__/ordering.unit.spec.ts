import {
  compareKeys,
  compareSequences,
  freshness,
  isoOrNull,
  orderKey,
  stableText,
} from "../ordering"

/** Ordering keys (supplier-pipeline.md section 8, "Ordering"). */

const now = new Date("2026-11-27T12:00:00Z")

describe("ordering", () => {
  it("parses only zoned ISO date-times", () => {
    expect(isoOrNull("2026-11-27T10:00:00+01:00")).toBe(
      "2026-11-27T09:00:00.000Z"
    )
    expect(isoOrNull("2026-11-27T10:00Z")).toBe("2026-11-27T10:00:00.000Z")
    for (const v of [
      "2026-11-27",
      "2026-11-27T10:00:00",
      1764237600000,
      null,
      "x".repeat(41),
      "2026-13-45T99:99:99Z",
    ]) {
      expect(isoOrNull(v)).toBeNull()
    }
  })

  it("compares sequences numerically when both are digits, else by code point", () => {
    expect(compareSequences("9", "10")).toBe(-1)
    expect(compareSequences("10", "10")).toBe(0)
    expect(compareSequences("123456789012345678901234567890", "99")).toBe(1)
    expect(compareSequences("b", "a")).toBe(1)
    expect(compareSequences("a9", "a10")).toBe(1)
    expect(compareSequences("x", "x")).toBe(0)
  })

  it("orders mixed key kinds deterministically", () => {
    const t = { kind: "time" as const, at: "2026-11-27T10:00:00.000Z" }
    const s = { kind: "sequence" as const, sequence: "1" }
    expect(compareKeys(t, s)).toBe(-1)
    expect(compareKeys(s, t)).toBe(1)
    expect(compareKeys(t, { ...t })).toBe(0)
    // A stored key of another kind (operator changed the mode) counts as newer.
    expect(freshness("source_sequence", s, { sequence: null, at: t.at })).toBe(
      "newer"
    )
    expect(freshness("source_timestamp", t, { sequence: "5", at: null })).toBe(
      "newer"
    )
  })

  it("builds the key of each mode", () => {
    const run = { observed_at: "2026-11-27T11:00:00Z", now }
    expect(orderKey("arrival", {}, run)).toEqual({
      ok: true,
      key: { kind: "time", at: "2026-11-27T11:00:00.000Z" },
    })
    expect(
      orderKey(
        "arrival",
        {},
        { ...run, run_started_at: "2026-11-27T10:30:00Z" }
      )
    ).toMatchObject({ key: { at: "2026-11-27T10:30:00.000Z" } })
    expect(
      orderKey("source_timestamp", { source_updated_at: "" }, run)
    ).toEqual({ ok: false, code: "ordering_key_missing" })
    expect(
      orderKey(
        "source_timestamp",
        { source_updated_at: "2026-11-27T12:59:00Z" },
        run
      ).ok
    ).toBe(true)
    expect(
      orderKey(
        "source_timestamp",
        { source_updated_at: "2026-11-27T13:01:00Z" },
        run
      )
    ).toEqual({ ok: false, code: "timestamp_in_future" })
    expect(orderKey("source_sequence", { source_sequence: "" }, run)).toEqual({
      ok: false,
      code: "ordering_key_missing",
    })
  })

  it("writes stable text for tie-breaking", () => {
    expect(
      stableText({ b: 1, a: [1, { d: null, c: "x" }], u: undefined })
    ).toBe('{"a":[1,{"c":"x","d":null}],"b":1}')
    expect(stableText(undefined)).toBe("undefined")
  })
})
