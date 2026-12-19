import shipment, { config as shipmentConfig } from "../customer-mail-shipment"
import canceled, {
  config as canceledConfig,
} from "../customer-mail-order-canceled"
import refund, { config as refundConfig } from "../customer-mail-refund"
import ret, { config as retConfig } from "../customer-mail-return"
import privacy, { config as privacyConfig } from "../customer-mail-privacy"

const send = jest.fn(async () => "sent")
jest.mock("../../modules/notifications/container", () => ({
  ...jest.requireActual("../../modules/notifications/customer-container"),
  sendCustomerMail: (...a: unknown[]) => (send as any)(...a),
}))

/** AG-013-12: each subscriber turns its event into one dispatch (template, subject) and ignores malformed data. */
const c = {} as any
beforeEach(() => send.mockClear())

it("listens to the right events", () => {
  expect(shipmentConfig.event).toBe("shipment.created")
  expect(canceledConfig.event).toBe("order.canceled")
  expect(refundConfig.event).toBe("ac.refund.succeeded")
  expect(retConfig.event).toBe("ac.return.state_changed")
  expect(privacyConfig.event).toBe("ac.privacy.completed")
})
it("shipment: fulfillment id, honours no_notification", async () => {
  await shipment({ event: { data: { id: "ful_1" } }, container: c } as any)
  expect(send).toHaveBeenCalledWith(c, "order-shipped", "ful_1")
  send.mockClear()
  await shipment({
    event: { data: { id: "ful_1", no_notification: true } },
    container: c,
  } as any)
  await shipment({ event: { data: { id: "x" } }, container: c } as any)
  expect(send).not.toHaveBeenCalled()
})
// B140-05b G4: the recovery sweep would otherwise send the suppressed mail.
it("shipment with no_notification records a skipped row for the sweep", async () => {
  const suppressed: unknown[][] = []
  const withStore = {
    resolve: () => ({
      recordSuppressed: async (...a: unknown[]) => void suppressed.push(a),
    }),
  } as any
  await shipment({
    event: { data: { id: "ful_9", no_notification: true } },
    container: withStore,
  } as any)
  expect(suppressed).toEqual([["order-shipped", "ful_9", "no_notification"]])
  expect(send).not.toHaveBeenCalled()
  const broken = {
    resolve: () => {
      throw new Error("down")
    },
  } as any
  await expect(
    shipment({
      event: { data: { id: "ful_9", no_notification: true } },
      container: broken,
    } as any)
  ).resolves.toBeUndefined()
})
it("canceled: order id only", async () => {
  await canceled({ event: { data: { id: "order_1" } }, container: c } as any)
  expect(send).toHaveBeenCalledWith(c, "order-cancelled", "order_1")
  await canceled({ event: { data: { id: 5 } }, container: c } as any)
  expect(send).toHaveBeenCalledTimes(1)
})
it("refund and privacy use store-scoped subjects", async () => {
  await refund({
    event: { data: { store_id: "s", refund_request_id: "r" } },
    container: c,
  } as any)
  expect(send).toHaveBeenCalledWith(c, "refund-issued", "s:r")
  await privacy({
    event: { data: { store_id: "s", request_id: "q" } },
    container: c,
  } as any)
  expect(send).toHaveBeenCalledWith(c, "privacy-completed", "s:q")
  await refund({ event: { data: {} }, container: c } as any)
  expect(send).toHaveBeenCalledTimes(2)
})
it("return: template follows the status, other states send nothing", async () => {
  const d = (status: string) =>
    ({
      event: { data: { store_id: "s", return_request_id: "r", status } },
      container: c,
    }) as any
  await ret(d("authorised"))
  await ret(d("rejected"))
  await ret(d("received"))
  await ret(d("in_transit"))
  expect(send.mock.calls.map((x: any) => x[1])).toEqual([
    "return-approved",
    "return-rejected",
    "return-received",
  ])
})
it("refund, privacy and return ignore a missing payload and each non-string id", async () => {
  const run = async (fn: any, data: unknown) =>
    fn({ event: { data }, container: c } as any)
  for (const data of [undefined, null]) {
    await run(refund, data)
    await run(privacy, data)
    await run(ret, data)
  }
  await run(refund, { store_id: "s", refund_request_id: 7 })
  await run(refund, { store_id: 7, refund_request_id: "r" })
  await run(privacy, { store_id: "s", request_id: 7 })
  await run(privacy, { store_id: 7, request_id: "q" })
  await run(ret, { store_id: "s", return_request_id: 7, status: "received" })
  await run(ret, { store_id: 7, return_request_id: "r", status: "received" })
  expect(send).not.toHaveBeenCalled()
})
