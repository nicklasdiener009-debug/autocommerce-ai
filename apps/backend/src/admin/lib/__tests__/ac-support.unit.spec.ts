import { canCheck, hasInjectionMarkers, waitingLabel } from "../ac-support"

describe("support inbox helpers", () => {
  it("waitingLabel", () => {
    expect(waitingLabel(0)).toBe("0m")
    expect(waitingLabel(59)).toBe("59m")
    expect(waitingLabel(185)).toBe("3h 5m")
    expect(waitingLabel(60 * 52)).toBe("2d 4h")
    expect(waitingLabel(-5)).toBe("0m")
    expect(waitingLabel(NaN)).toBe("0m")
  })
  it("injection markers", () => {
    expect(hasInjectionMarkers(["complaint"])).toBe(false)
    expect(hasInjectionMarkers(["instruction_like_text"])).toBe(true)
    expect(hasInjectionMarkers(["obfuscated_text", "complaint"])).toBe(true)
    expect(hasInjectionMarkers(null, true)).toBe(true)
    expect(hasInjectionMarkers(undefined)).toBe(false)
  })
  it("canCheck", () => {
    expect(canCheck("  \n")).toBe(false)
    expect(canCheck("hi")).toBe(true)
  })
})
