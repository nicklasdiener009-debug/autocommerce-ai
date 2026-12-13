import {
  canCheck,
  hasInjectionMarkers,
  pageWindow,
  waitingLabel,
} from "../ac-support"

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

describe("case list paging", () => {
  it("first, middle and last page", () => {
    expect(pageWindow(0, 25, 60)).toEqual({
      from: 1,
      to: 25,
      hasPrev: false,
      hasNext: true,
    })
    expect(pageWindow(25, 25, 60)).toEqual({
      from: 26,
      to: 50,
      hasPrev: true,
      hasNext: true,
    })
    expect(pageWindow(50, 25, 60)).toEqual({
      from: 51,
      to: 60,
      hasPrev: true,
      hasNext: false,
    })
  })
  it("empty and bad input", () => {
    expect(pageWindow(0, 25, 0)).toEqual({
      from: 0,
      to: 0,
      hasPrev: false,
      hasNext: false,
    })
    expect(pageWindow(NaN, 25, 5)).toEqual({
      from: 1,
      to: 5,
      hasPrev: false,
      hasNext: false,
    })
  })
})
