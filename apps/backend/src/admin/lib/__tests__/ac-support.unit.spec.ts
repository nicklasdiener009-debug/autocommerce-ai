import {
  canCheck,
  hasInjectionMarkers,
  replyState,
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

describe("replyState (AG-010-36)", () => {
  const ev = (type: string, message_id = "m1", effect_mode = "simulation") => ({
    type,
    data: { message_id, effect_mode },
  })
  it("reads the last send event of the message", () => {
    expect(replyState([], "m1")).toEqual({ state: "none", mode: null })
    expect(replyState(undefined, "m1").state).toBe("none")
    expect(
      replyState([ev("reply_send_started"), ev("reply_sent")], "m1")
    ).toEqual({
      state: "sent",
      mode: "simulation",
    })
    expect(replyState([ev("reply_send_started")], "m1").state).toBe("unknown")
    expect(replyState([ev("reply_send_uncertain")], "m1").state).toBe("unknown")
    expect(replyState([ev("reply_send_failed")], "m1").state).toBe("failed")
    expect(replyState([ev("reply_sent", "m2")], "m1").state).toBe("none")
  })
})
