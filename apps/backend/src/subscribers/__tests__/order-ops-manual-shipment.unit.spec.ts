import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../../modules/order-ops"
import orderOpsManualShipment, { config } from "../order-ops-manual-shipment"

/** IR-W2-97 L4: the subscriber's own filtering, lookup and error handling. */
function setup(opts: { link?: string | null; failQuery?: boolean } = {}) {
  const queries: unknown[] = []
  const scheduled: unknown[] = []
  const query = {
    graph: async (q: unknown) => {
      queries.push(q)
      if (opts.failQuery) throw new Error("db down")
      return {
        data: opts.link === null ? [] : [{ order_id: opts.link ?? "order_1" }],
      }
    },
  }
  const store = {
    scheduleFromEvent: async (i: unknown) => {
      scheduled.push(i)
      return { found: false, duplicate: false }
    },
  }
  const container = {
    resolve: (key: string) =>
      key === ContainerRegistrationKeys.QUERY
        ? query
        : key === ORDER_OPS_MODULE
          ? store
          : {},
  }
  const run = (data: unknown) =>
    orderOpsManualShipment({
      event: { name: "shipment.created", data },
      container,
    } as never)
  return { run, queries, scheduled }
}

describe("order-ops manual shipment subscriber", () => {
  it("listens to Medusa's shipment.created", () => {
    expect(config.event).toBe("shipment.created")
  })

  it("schedules the fulfilment's order once per fulfilment id", async () => {
    const t = setup()
    await t.run({ id: "ful_1" })
    expect(t.queries[0]).toMatchObject({
      entity: "order_fulfillment",
      filters: { fulfillment_id: "ful_1" },
    })
    expect(t.scheduled).toEqual([
      {
        order_id: "order_1",
        event_id: "shipment.created:ful_1",
        consumer: "order_ops",
      },
    ])
  })

  it("ignores non-fulfilment ids and fulfilments of no order (returns)", async () => {
    const t = setup({ link: null })
    await t.run({ id: "ret_1" })
    await t.run({})
    expect(t.queries).toHaveLength(0)
    await t.run({ id: "ful_2" })
    expect(t.queries).toHaveLength(1)
    expect(t.scheduled).toHaveLength(0)
  })

  it("never throws into Medusa", async () => {
    const t = setup({ failQuery: true })
    await expect(t.run({ id: "ful_3" })).resolves.toBeUndefined()
  })
})
