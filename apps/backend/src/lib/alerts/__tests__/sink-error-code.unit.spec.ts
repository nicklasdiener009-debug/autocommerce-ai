import { sinkErrorCode } from "../medusa"

describe("sinkErrorCode (B167-06 log hygiene)", () => {
  it("never returns the message of an error", () => {
    const e = new Error("550 mailbox jane.doe@example.com rejected")
    expect(sinkErrorCode(e)).toBe("Error")
    expect(sinkErrorCode(e)).not.toMatch(/@|jane/)
  })
  it("uses a safe code when present", () => {
    expect(
      sinkErrorCode(Object.assign(new Error("x"), { code: "ECONNRESET" }))
    ).toBe("ECONNRESET")
  })
  it("ignores a code that is not identifier-shaped", () => {
    expect(
      sinkErrorCode(Object.assign(new Error("x"), { code: "to: a@b.c" }))
    ).toBe("Error")
  })
  it("handles non-errors", () => {
    expect(sinkErrorCode(null)).toBe("unknown")
    expect(sinkErrorCode("a@b.c")).toBe("unknown")
  })
})
