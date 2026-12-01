/**
 * R-032 (PROMPT-004 AG-004-02): the thin Medusa entry points of order
 * notifications and reconciliation. They must pass only well-formed
 * identifiers on, never throw into Medusa, and keep their event names and
 * schedules (other code and docs depend on them).
 */
const sendOrderConfirmation = jest.fn()
const alertUnreconciled = jest.fn()
const dispatchDeps = jest.fn()
const runDueDispatches = jest.fn()
const detectUnreconciledPayments = jest.fn()

jest.mock("../modules/notifications/container", () => ({
  sendOrderConfirmation: (...a: unknown[]) => sendOrderConfirmation(...a),
  alertUnreconciled: (...a: unknown[]) => alertUnreconciled(...a),
  dispatchDeps: (...a: unknown[]) => dispatchDeps(...a),
}))
jest.mock("../modules/notifications/dispatch", () => ({
  runDueDispatches: (...a: unknown[]) => runDueDispatches(...a),
}))
jest.mock("../modules/notifications/detection", () => ({
  detectUnreconciledPayments: (...a: unknown[]) =>
    detectUnreconciledPayments(...a),
}))

import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import orderPlaced, {
  config as orderPlacedConfig,
} from "../subscribers/order-placed-confirmation"
import unreconciled, {
  config as unreconciledConfig,
  PAYMENT_UNRECONCILED_EVENT,
} from "../subscribers/payment-unreconciled-alert"
import detectJob, {
  config as detectConfig,
} from "../jobs/detect-unreconciled-payments"
import retryJob, { config as retryConfig } from "../jobs/notification-retries"
import { UNRECONCILED_EVENT } from "../lib/checkout/cart-binding"

const errors: string[] = []
const container = {
  resolve: (k: string) =>
    k === ContainerRegistrationKeys.LOGGER
      ? { error: (m: string) => errors.push(m) }
      : undefined,
} as any

beforeEach(() => {
  jest.clearAllMocks()
  errors.length = 0
})

describe("order.placed subscriber", () => {
  it("sends the confirmation for an order id", async () => {
    await orderPlaced({ event: { data: { id: "order_01" } }, container } as any)
    expect(sendOrderConfirmation).toHaveBeenCalledWith(container, "order_01")
  })

  it.each([undefined, {}, { id: 7 }, { id: "cart_01" }, { id: "" }])(
    "ignores a malformed payload %p",
    async (data) => {
      await orderPlaced({ event: { data }, container } as any)
      expect(sendOrderConfirmation).not.toHaveBeenCalled()
    }
  )

  it("listens on order.placed", () => {
    expect(orderPlacedConfig.event).toBe("order.placed")
  })
})

describe("ac.payment.unreconciled subscriber", () => {
  it("alerts once per payment session from the event path", async () => {
    await unreconciled({
      event: { data: { cart_id: "cart_1", payment_session_id: "payses_1" } },
      container,
    } as any)
    expect(alertUnreconciled).toHaveBeenCalledWith(
      container,
      "payses_1",
      "event"
    )
  })

  it.each([undefined, {}, { cart_id: "cart_1" }, { payment_session_id: 1 }])(
    "ignores a payload without a session id %p",
    async (data) => {
      await unreconciled({ event: { data }, container } as any)
      expect(alertUnreconciled).not.toHaveBeenCalled()
    }
  )

  it("listens on the same event name the checkout paths emit", () => {
    expect(PAYMENT_UNRECONCILED_EVENT).toBe(UNRECONCILED_EVENT)
    expect(unreconciledConfig.event).toBe(UNRECONCILED_EVENT)
  })
})

describe("detection job", () => {
  it("runs detection every 5 minutes", async () => {
    detectUnreconciledPayments.mockResolvedValue([])
    await detectJob(container)
    expect(detectUnreconciledPayments).toHaveBeenCalledWith(container)
    expect(detectConfig).toEqual({
      name: "ac-detect-unreconciled-payments",
      schedule: "*/5 * * * *",
    })
    expect(errors).toEqual([])
  })

  it("a failure is logged with its code only and never thrown into the scheduler", async () => {
    detectUnreconciledPayments.mockRejectedValue(
      Object.assign(new Error("connect guest@example.com"), {
        code: "ECONNREFUSED",
      })
    )
    await expect(detectJob(container)).resolves.toBeUndefined()
    expect(errors).toEqual([
      "[notifications] detection.failed code=ECONNREFUSED",
    ])
    detectUnreconciledPayments.mockRejectedValue(new Error("x"))
    await detectJob(container)
    expect(errors[1]).toBe("[notifications] detection.failed code=unknown")
  })
})

describe("notification retry job", () => {
  it("runs due dispatches with the container's wiring every minute", async () => {
    const deps = { store: {} }
    dispatchDeps.mockReturnValue(deps)
    await retryJob(container)
    expect(dispatchDeps).toHaveBeenCalledWith(container)
    expect(runDueDispatches).toHaveBeenCalledWith(deps)
    expect(retryConfig).toEqual({
      name: "ac-notification-retries",
      schedule: "* * * * *",
    })
  })
})
