import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../../../modules/store-launch/setup"
import { PricingError } from "../../../modules/pricing/errors"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../../lib/ops/exception-port"
import {
  COST_SOURCE_KEY,
  type CostSource,
} from "../../../workflows/pricing/cost-source"
import { inputs } from "../../../workflows/pricing/__tests__/fixtures"
import { refuseDraftOrderBelowMarginFloor } from "../draft-order-margin-floor"

/**
 * B140-08: POST /admin/draft-orders/:id/convert-to-order keeps the margin
 * floor. Fixture cost data (FIXTURE, workflows/pricing/__tests__/fixtures).
 */

const store = {
  id: "acstore_a",
  market: "nl",
  currency: "eur",
  sales_channel_id: "sc_a",
  price_list_id: "pl_a",
}

function run(opts: {
  order?: Record<string, unknown> | null
  source?: CostSource
  graphFails?: boolean
}) {
  const port = new RecordingExceptionPort()
  const source: CostSource = opts.source ?? {
    async derive(s, v) {
      return { inputs: inputs(s.id, v), cost_observed_at: new Date() }
    },
  }
  const reg: Record<string, unknown> = {
    [STORE_LAUNCH_MODULE]: { listStores: async () => [store] },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (c: { entity: string }) => {
        if (opts.graphFails) throw new Error("db down")
        if (c.entity === "order")
          return { data: opts.order === null ? [] : [opts.order] }
        return { data: [{ id: "variant_1", price_set: { id: "ps1" } }] }
      },
    },
    [Modules.PRICING]: {
      listPrices: async () => [
        {
          price_list_id: "pl_a",
          price_set_id: "ps1",
          currency_code: "eur",
          amount: 50,
          price_rules: [],
        },
      ],
    },
    [ContainerRegistrationKeys.LOGGER]: { warn: () => {}, info: () => {} },
    [COST_SOURCE_KEY]: source,
    [EXCEPTION_PORT_KEY]: port,
  }
  const req = {
    params: { id: "order_draft_1" },
    scope: {
      resolve: (k: string) => {
        if (!(k in reg)) throw new Error(`not registered: ${k}`)
        return reg[k]
      },
    },
  } as any
  const res: any = {
    statusCode: 0,
    body: null,
    status(c: number) {
      this.statusCode = c
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
  }
  const next = jest.fn()
  return refuseDraftOrderBelowMarginFloor(req, res, next).then(() => ({
    res,
    next,
    port,
  }))
}

const order = (unit_price: number, sales_channel_id: string | null) => ({
  id: "order_draft_1",
  sales_channel_id,
  region_id: "reg_eu",
  items: [
    {
      variant_id: "variant_1",
      quantity: 1,
      unit_price,
      is_tax_inclusive: true,
      adjustments: [],
    },
  ],
  shipping_methods: [],
})

describe("refuseDraftOrderBelowMarginFloor (B140-08)", () => {
  it("converts a draft order that keeps the floor", async () => {
    const { res, next } = await run({ order: order(50, "sc_a") })
    expect(next).toHaveBeenCalled()
    expect(res.statusCode).toBe(0)
  })

  it("refuses a store-channel draft order below the floor", async () => {
    const { res, next, port } = await run({ order: order(5, "sc_a") })
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
    expect(res.body.code).toBe("below_store_price")
    expect(port.opened[0]).toMatchObject({
      store_id: "acstore_a",
      dedupe_key:
        "draft_order_margin_floor:margin_below_minimum:acstore_a:variant_1",
    })
  })

  it("refuses a draft order without a channel below a selling store's floor", async () => {
    const { res, next } = await run({ order: order(5, null) })
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
  })

  it("refuses a draft order whose product has no cost data", async () => {
    const { res, next } = await run({
      order: order(50, "sc_a"),
      source: {
        async derive() {
          throw new PricingError("cost_data_missing", 409, "no valid cost")
        },
      },
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
  })

  it("passes an unknown id on to Medusa's 404", async () => {
    const { next } = await run({ order: null })
    expect(next).toHaveBeenCalled()
  })

  it("fails closed when the order cannot be read", async () => {
    const { res, next } = await run({
      order: order(50, "sc_a"),
      graphFails: true,
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(500)
  })
})
