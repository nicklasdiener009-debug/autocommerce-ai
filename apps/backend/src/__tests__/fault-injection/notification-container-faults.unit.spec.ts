import orderPlacedConfirmation from "../../subscribers/order-placed-confirmation"
import {
  alertUnreconciled,
  sendOrderConfirmation,
} from "../../modules/notifications/container"

/**
 * AG-015-18: the customer-facing order flow must survive a broken
 * notification stack (module missing, store down, Medusa notification
 * module throwing). Entry points are documented "never throws".
 */
const brokenContainer = (failOn?: string) =>
  ({
    resolve: (key: string) => {
      if (!failOn || key === failOn) throw new Error("resolution failed: boom")
      if (key === "logger") return { info() {}, warn() {}, error() {} }
      return {
        graph: async () => {
          throw new Error("db down")
        },
        ensureDispatch: async () => {
          throw new Error("db down")
        },
        createNotifications: async () => {
          throw new Error("provider down")
        },
      }
    },
  }) as any

describe("notification entry points with a broken container", () => {
  it.each([undefined, "query", "ac_notifications", "notification"])(
    "sendOrderConfirmation never throws (failing key: %s)",
    async (k) => {
      await expect(
        sendOrderConfirmation(brokenContainer(k), "order_01")
      ).resolves.toBeDefined()
    }
  )

  it("alertUnreconciled never throws", async () => {
    await expect(
      alertUnreconciled(
        brokenContainer(),
        "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "worker"
      )
    ).resolves.toBeDefined()
  })

  it("the order.placed subscriber never throws and ignores junk events", async () => {
    for (const data of [undefined, null, {}, { id: 5 }, { id: "cart_1" }]) {
      await expect(
        orderPlacedConfirmation({
          event: { data } as any,
          container: brokenContainer(),
        } as any)
      ).resolves.toBeUndefined()
    }
    await expect(
      orderPlacedConfirmation({
        event: { data: { id: "order_01" } },
        container: brokenContainer(),
      } as any)
    ).resolves.toBeUndefined()
  })
})
