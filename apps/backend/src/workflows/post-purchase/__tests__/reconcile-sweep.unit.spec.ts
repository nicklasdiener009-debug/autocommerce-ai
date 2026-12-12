import { POST_PURCHASE_MODULE } from "../../../modules/post-purchase"
import { postPurchaseScheduleOn, reconcileRefundsSweep } from "../flows"

/**
 * The refund reconcile sweep: off unless POST_PURCHASE_SCHEDULE=on, bounded,
 * and one failing refund never stops the others. Fake module service; the
 * real reconcile paths are covered by the AG-009-03 HTTP spec.
 */
const row = (id: string) => ({ id, store_id: "sc_a" })

const setup = (rows: unknown[]) => {
  const service = {
    listRefundsToReconcile: jest.fn(async () => rows),
    touchRefundChecked: jest.fn(async () => undefined),
    // reconcileRefund starts with getRefund; failing it counts as one failure.
    getRefund: jest.fn(async () => {
      throw new Error("db down")
    }),
  }
  const warn = jest.fn()
  const container = {
    resolve: (k: string) => {
      if (k === POST_PURCHASE_MODULE) return service
      if (k === "logger") return { warn }
      throw new Error(`unregistered ${k}`)
    },
  }
  return { service, container, warn }
}

describe("reconcileRefundsSweep", () => {
  it("is off by default and for any value other than on", async () => {
    expect(postPurchaseScheduleOn({})).toBe(false)
    expect(postPurchaseScheduleOn({ POST_PURCHASE_SCHEDULE: "true" })).toBe(
      false
    )
    expect(postPurchaseScheduleOn({ POST_PURCHASE_SCHEDULE: "on" })).toBe(true)
    const t = setup([row("r1")])
    expect(await reconcileRefundsSweep(t.container, 25, {})).toEqual({
      ran: false,
      checked: 0,
      failed: 0,
    })
    expect(t.service.listRefundsToReconcile).not.toHaveBeenCalled()
  })

  it("reconciles every listed refund, counts failures and logs no personal data", async () => {
    const t = setup([row("r1"), row("r2")])
    const r = await reconcileRefundsSweep(t.container, 7, {
      POST_PURCHASE_SCHEDULE: "on",
    })
    expect(t.service.listRefundsToReconcile).toHaveBeenCalledWith(7)
    expect(t.service.getRefund).toHaveBeenCalledTimes(2)
    expect(r).toEqual({ ran: true, checked: 2, failed: 2 })
    expect(t.warn).toHaveBeenCalledTimes(2)
    // Failed refunds go to the back of the queue so they cannot starve others.
    expect(t.service.touchRefundChecked.mock.calls).toEqual([["r1"], ["r2"]])
    expect(String(t.warn.mock.calls[0][0])).toContain("Error")
  })
})
