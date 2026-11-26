import { describe, expect, it } from "vitest"
import {
  POLL_INTERVAL_MS,
  POLL_MAX_MS,
  paymentView,
  pollPhase,
  shouldScheduleRefresh,
} from "@/lib/payment-state"
import { orderFixture } from "./fixtures"

describe("return page state machine", () => {
  it("shows paid only when the backend says paid and returns the order", () => {
    expect(paymentView({ state: "paid", order: orderFixture })).toBe("paid")
    expect(paymentView({ state: "paid" })).toBe("pending")
  })

  it("maps every other backend state", () => {
    expect(paymentView({ state: "pending" })).toBe("pending")
    expect(paymentView({ state: "failed" })).toBe("failed")
    expect(paymentView({ state: "expired" })).toBe("expired")
    expect(paymentView({ state: "canceled" })).toBe("canceled")
    expect(paymentView({ state: "needs_attention" })).toBe("needs_attention")
  })

  it("shows no data without a token or for an unknown reference", () => {
    expect(paymentView(null)).toBe("no_access")
    expect(paymentView({ state: "weird" as never })).toBe("no_access")
  })

  it("polls every 2 s for at most 60 s, then stops", () => {
    expect(POLL_INTERVAL_MS).toBe(2000)
    expect(POLL_MAX_MS).toBe(60000)
    expect(pollPhase(0)).toBe("polling")
    expect(pollPhase(59_999)).toBe("polling")
    expect(pollPhase(60_000)).toBe("stalled")
    let refreshes = 0
    for (
      let elapsed = 0;
      shouldScheduleRefresh("pending", elapsed);
      elapsed += POLL_INTERVAL_MS
    ) {
      refreshes++
    }
    expect(refreshes).toBe(29)
    expect(shouldScheduleRefresh("paid", 0)).toBe(false)
    expect(shouldScheduleRefresh("failed", 0)).toBe(false)
    expect(shouldScheduleRefresh("needs_attention", 0)).toBe(false)
  })
})
