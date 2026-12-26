import {
  addStoreToPricingContext,
  AMBIGUOUS_KEY_EVENT,
  cartPricingContext,
  PRICE_LISTS_MANAGED,
  rejectAdminPriceListWrites,
  rejectSalesChannelChange,
  requireKeyChannelOnCartCreate,
  PRODUCT_NOT_AVAILABLE,
  PRODUCT_SAFETY_MISSING,
  requireLineProductAvailableOnRaise,
  requireVariantInCartChannel,
  SALES_CHANNEL_NOT_ALLOWED,
  storeChannel,
} from ".."
import fc from "fast-check"
import { PRICING_MODULE } from "../../../modules/pricing"
import { STORE_LAUNCH_MODULE } from "../../../modules/store-launch/setup"

type Handler = (input: unknown) => { result: unknown }
let pricingHook: Handler | undefined
jest.mock("@medusajs/medusa/core-flows", () => ({
  createCartWorkflow: {
    hooks: {
      setPricingContext: (handler: Handler) => {
        pricingHook = handler
      },
    },
  },
}))
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  StepResponse: class {
    constructor(public result: unknown) {}
  },
}))

function productRequest(
  pricingContext: Record<string, unknown> | undefined,
  salesChannelIds?: string[]
) {
  const warn = jest.fn()
  const req = {
    pricingContext,
    publishable_key_context:
      salesChannelIds === undefined
        ? undefined
        : { key: "pk", sales_channel_ids: salesChannelIds },
    scope: { resolve: () => ({ warn }) },
  }
  const next = jest.fn()
  addStoreToPricingContext(req as any, {} as any, next)
  return { req, warn, next }
}

function guard(body: unknown) {
  const json = jest.fn()
  const res = { status: jest.fn(() => ({ json })) }
  const next = jest.fn()
  rejectSalesChannelChange({ body } as any, res as any, next)
  return { res, json, next }
}

describe("storeChannel", () => {
  it("names the single channel, counting duplicates once", () => {
    expect(storeChannel(["sc_a", "sc_a"])).toEqual({
      channel: "sc_a",
      count: 1,
    })
  })

  it.each([
    [undefined, 0],
    [[], 0],
    [["sc_a", "sc_b"], 2],
  ])("names no channel for %j", (ids, count) => {
    expect(storeChannel(ids)).toEqual({ count })
  })
})

describe("addStoreToPricingContext", () => {
  it("leaves a request without pricingContext untouched", () => {
    const { req, warn, next } = productRequest(undefined, ["sc_a"])
    expect(req.pricingContext).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("adds the key's one channel and keeps Medusa's context", () => {
    const { req, warn, next } = productRequest(
      { region_id: "reg_nl", currency_code: "eur" },
      ["sc_a"]
    )
    expect(req.pricingContext).toEqual({
      region_id: "reg_nl",
      currency_code: "eur",
      sales_channel_id: "sc_a",
    })
    expect(warn).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("adds no channel for a key with several and logs without IDs", () => {
    const { req, warn, next } = productRequest({ region_id: "reg_nl" }, [
      "sc_a",
      "sc_b",
    ])
    expect(req.pricingContext).toEqual({ region_id: "reg_nl" })
    expect(warn).toHaveBeenCalledTimes(1)
    const line = warn.mock.calls[0][0] as string
    expect(line).toBe(`[store-pricing] ${AMBIGUOUS_KEY_EVENT} sales_channels=2`)
    expect(line).not.toMatch(/sc_|pk/)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each([[[]], [undefined]])(
    "adds no channel and logs nothing for channels %j",
    (ids) => {
      const { req, warn, next } = productRequest({ region_id: "reg_nl" }, ids)
      expect(req.pricingContext).toEqual({ region_id: "reg_nl" })
      expect(warn).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledTimes(1)
    }
  )
})

describe("rejectSalesChannelChange", () => {
  it.each([
    [{ email: "guest@example.com" }],
    [{}],
    [undefined],
    [null],
    ["text"],
  ])("passes body %j", (body) => {
    const { res, next } = guard(body)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it.each([["sc_b"], [null], [""], [undefined]])(
    "refuses sales_channel_id %j",
    (value) => {
      const { res, json, next } = guard({ email: "x", sales_channel_id: value })
      expect(next).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(400)
      expect(json).toHaveBeenCalledWith(SALES_CHANNEL_NOT_ALLOWED)
    }
  )
})

function createGuard(body: unknown, salesChannelIds?: string[]) {
  const json = jest.fn()
  const res = { status: jest.fn(() => ({ json })) }
  const next = jest.fn()
  const req = {
    body,
    publishable_key_context:
      salesChannelIds === undefined
        ? undefined
        : { key: "pk", sales_channel_ids: salesChannelIds },
  }
  requireKeyChannelOnCartCreate(req as any, res as any, next)
  return { res, json, next }
}

describe("requireKeyChannelOnCartCreate", () => {
  it.each([
    [{ region_id: "reg_1" }, ["sc_a"]],
    [{ region_id: "reg_1" }, []],
    [undefined, ["sc_a"]],
    [{ sales_channel_id: "sc_a" }, ["sc_a"]],
  ])("passes body %j with key channels %j", (body, channels) => {
    const { res, next } = createGuard(body, channels)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it.each([
    [{ sales_channel_id: "sc_b" }, ["sc_a"]],
    [{ sales_channel_id: "sc_a" }, []],
    [{ sales_channel_id: "sc_a" }, undefined],
    [{ sales_channel_id: "sc_a" }, ["sc_a", "sc_b"]],
    [{ sales_channel_id: null }, ["sc_a"]],
  ])("refuses body %j with key channels %j", (body, channels) => {
    const { res, json, next } = createGuard(body, channels)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(json).toHaveBeenCalledWith(SALES_CHANNEL_NOT_ALLOWED)
  })
})

describe("rejectAdminPriceListWrites", () => {
  it("answers 403 and never calls next", () => {
    const json = jest.fn()
    const res = { status: jest.fn(() => ({ json })) }
    const next = jest.fn()
    rejectAdminPriceListWrites({} as any, res as any, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith(PRICE_LISTS_MANAGED)
  })
})

describe("cart pricing hook", () => {
  it("registers one handler that returns the cart's channel", () => {
    require("../../../workflows/hooks/create-cart-pricing")
    expect(pricingHook).toBeDefined()
    expect(pricingHook!({ salesChannel: { id: "sc_a" } }).result).toEqual({
      sales_channel_id: "sc_a",
    })
  })

  it.each([[{}], [{ salesChannel: null }], [{ salesChannel: { id: null } }]])(
    "adds nothing for %j",
    (input) => {
      expect(cartPricingContext(input)).toEqual({})
    }
  )
})

/** FINAL-03 hold fakes: the store behind a channel and its held variants. */
type HoldOpts = { held?: string[]; storeError?: boolean; noStore?: boolean }
const holdScope = (graph: unknown, o: HoldOpts = {}) => ({
  resolve: (k: string) => {
    if (k === STORE_LAUNCH_MODULE)
      return {
        findStoreByChannel: async (sc: string) => {
          if (o.storeError) throw new Error("db down")
          return o.noStore ? null : { id: `store_of_${sc}` }
        },
      }
    if (k === PRICING_MODULE)
      return {
        heldVariants: async (_store: string, ids: string[]) =>
          ids.filter((id) => (o.held ?? []).includes(id)),
      }
    return { graph }
  },
})

const SAFE = {
  manufacturer: {
    name: "Example Maker BV",
    address: "1 Teststraat, 3511 AA Utrecht",
    contact: "safety@maker.example.test",
    country: "NL",
  },
  warnings: {
    "de-DE": "Nicht für Kinder unter 3 Jahren.",
    "nl-NL": "Niet voor kinderen onder 3 jaar.",
  },
}

describe("requireVariantInCartChannel GPSR gate (B170-04)", () => {
  const saved = { ...process.env }
  beforeEach(() => {
    // integration-tests/setup.js sets it to 0 for HTTP specs; the gate is on here.
    delete process.env.CATALOGUE_GPSR_REQUIRED
  })
  afterEach(() => {
    process.env = { ...saved }
  })
  async function add(
    metadata: Record<string, unknown> | undefined,
    hold: HoldOpts = {}
  ) {
    const json = jest.fn()
    const res = { status: jest.fn(() => ({ json })) }
    const next = jest.fn()
    const graph = jest.fn(async ({ entity }: { entity: string }) =>
      entity === "cart"
        ? { data: [{ sales_channel_id: "sc_a" }] }
        : {
            data: [
              {
                id: "v1",
                product: {
                  status: "published",
                  sales_channels: [{ id: "sc_a" }],
                  metadata,
                },
              },
            ],
          }
    )
    const req = {
      params: { id: "cart_1" },
      body: { variant_id: "v1", quantity: 1 },
      publishable_key_context: { sales_channel_ids: [] },
      scope: holdScope(graph, hold),
    }
    await requireVariantInCartChannel(req as any, res as any, next)
    return { res, json, next }
  }

  it("refuses a published variant without safety data (default on)", async () => {
    delete process.env.CATALOGUE_GPSR_REQUIRED
    const { next, res, json } = await add({})
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "product_safety_missing" })
    )
  })

  it("refuses incomplete safety data", async () => {
    const { next, res } = await add({ ac_safety: { manufacturer: {} } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
  })

  it("accepts complete safety data", async () => {
    const { next } = await add({ ac_safety: SAFE })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("=0 turns it off outside production only", async () => {
    process.env.CATALOGUE_GPSR_REQUIRED = "0"
    process.env.NODE_ENV = "test"
    expect((await add({})).next).toHaveBeenCalledTimes(1)
    process.env.NODE_ENV = "production"
    const { next, res } = await add({})
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
  })

  it("applies the GPSR gate and the FINAL-03 hold independently", async () => {
    const held = await add({ ac_safety: SAFE }, { held: ["v1"] })
    expect(held.next).not.toHaveBeenCalled()
    expect(held.res.status).toHaveBeenCalledWith(409)
    expect(held.json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
    const unsafe = await add({}, { held: [] })
    expect(unsafe.next).not.toHaveBeenCalled()
    expect(unsafe.json).toHaveBeenCalledWith(PRODUCT_SAFETY_MISSING)
    // both at once is refused, and once only
    const both = await add({}, { held: ["v1"] })
    expect(both.next).not.toHaveBeenCalled()
    expect(both.res.status).toHaveBeenCalledTimes(1)
    // the hold does not depend on the GPSR switch
    process.env.CATALOGUE_GPSR_REQUIRED = "0"
    const off = await add({}, { held: ["v1"] })
    expect(off.next).not.toHaveBeenCalled()
    expect(off.json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
    expect((await add({ ac_safety: SAFE })).next).toHaveBeenCalledTimes(1)
  })
})

describe("requireVariantInCartChannel", () => {
  function run(
    opts: {
      params?: Record<string, string>
      body: unknown
      cartChannel?: string | null
      keyChannels?: string[]
      variants: {
        id: string
        status: string
        channels: string[]
        metadata?: Record<string, unknown>
      }[]
    } & HoldOpts
  ) {
    const json = jest.fn()
    const res = { status: jest.fn(() => ({ json })) }
    const next = jest.fn()
    const graph = jest.fn(async ({ entity }: { entity: string }) =>
      entity === "cart"
        ? { data: [{ sales_channel_id: opts.cartChannel }] }
        : {
            data: opts.variants.map((v) => ({
              id: v.id,
              product: {
                status: v.status,
                sales_channels: v.channels.map((id) => ({ id })),
                metadata: v.metadata ?? { ac_safety: SAFE },
              },
            })),
          }
    )
    const req = {
      params: opts.params ?? {},
      body: opts.body,
      publishable_key_context: { sales_channel_ids: opts.keyChannels ?? [] },
      scope: holdScope(graph, opts),
    }
    return requireVariantInCartChannel(req as any, res as any, next).then(
      () => ({ res, json, next, graph })
    )
  }

  it("passes a published variant linked to the cart's channel", async () => {
    const { next, res } = await run({
      params: { id: "cart_1" },
      body: { variant_id: "v1", quantity: 1 },
      cartChannel: "sc_a",
      variants: [{ id: "v1", status: "published", channels: ["sc_a"] }],
    })
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it.each([
    ["not linked to the channel", "published", ["sc_b"]],
    ["unpublished", "draft", ["sc_a"]],
  ])("refuses a variant that is %s with 409", async (_n, status, channels) => {
    const { next, res, json } = await run({
      params: { id: "cart_1" },
      body: { variant_id: "v1", quantity: 1 },
      cartChannel: "sc_a",
      variants: [{ id: "v1", status, channels }],
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
  })

  it("FINAL-03: refuses a variant held by an open margin or cost alert", async () => {
    const held = await run({
      params: { id: "cart_1" },
      body: { variant_id: "v1", quantity: 1 },
      cartChannel: "sc_a",
      variants: [{ id: "v1", status: "published", channels: ["sc_a"] }],
      held: ["v1"],
    })
    expect(held.next).not.toHaveBeenCalled()
    expect(held.res.status).toHaveBeenCalledWith(409)
    expect(held.json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
    // a channel without a store profile has no alerts: nothing is held
    const noStore = await run({
      params: { id: "cart_1" },
      body: { variant_id: "v1", quantity: 1 },
      cartChannel: "sc_a",
      variants: [{ id: "v1", status: "published", channels: ["sc_a"] }],
      held: ["v1"],
      noStore: true,
    })
    expect(noStore.next).toHaveBeenCalledTimes(1)
  })

  it("FINAL-03: a failing hold lookup adds nothing (fails closed)", async () => {
    await expect(
      run({
        params: { id: "cart_1" },
        body: { variant_id: "v1", quantity: 1 },
        cartChannel: "sc_a",
        variants: [{ id: "v1", status: "published", channels: ["sc_a"] }],
        storeError: true,
      })
    ).rejects.toThrow("db down")
  })

  it("FINAL-03 property: cart creation passes iff no item is held", async () => {
    const ids = ["v1", "v2", "v3", "v4"]
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(ids, { minLength: 1 }),
        fc.subarray(ids),
        async (items, held) => {
          const r = await run({
            body: {
              items: items.map((variant_id) => ({ variant_id, quantity: 1 })),
            },
            keyChannels: ["sc_a"],
            variants: ids.map((id) => ({
              id,
              status: "published",
              channels: ["sc_a"],
            })),
            held,
          })
          const blocked = items.some((i) => held.includes(i))
          expect(r.next).toHaveBeenCalledTimes(blocked ? 0 : 1)
          if (blocked) expect(r.res.status).toHaveBeenCalledWith(409)
        }
      ),
      { numRuns: 100 }
    )
  })

  it("checks the key's channel on cart creation with items", async () => {
    const refused = await run({
      body: { items: [{ variant_id: "v1", quantity: 1 }] },
      keyChannels: ["sc_a"],
      variants: [{ id: "v1", status: "published", channels: ["sc_b"] }],
    })
    expect(refused.res.status).toHaveBeenCalledWith(409)
    const ok = await run({
      body: { items: [{ variant_id: "v1", quantity: 1 }] },
      keyChannels: ["sc_a"],
      variants: [{ id: "v1", status: "published", channels: ["sc_a"] }],
    })
    expect(ok.next).toHaveBeenCalledTimes(1)
  })

  it("does nothing without a variant", async () => {
    const a = await run({ params: { id: "c" }, body: {}, variants: [] })
    expect(a.next).toHaveBeenCalledTimes(1)
  })

  it("fails closed with 409 when no channel resolves", async () => {
    const b = await run({
      params: { id: "c" },
      body: { variant_id: "v1" },
      cartChannel: null,
      variants: [],
    })
    const c = await run({
      body: { items: [{ variant_id: "v1" }] },
      variants: [],
    })
    for (const r of [b, c]) {
      expect(r.next).not.toHaveBeenCalled()
      expect(r.res.status).toHaveBeenCalledWith(409)
    }
  })

  it("refuses cart creation with a mix of good and draft items", async () => {
    const r = await run({
      body: {
        items: [
          { variant_id: "v1", quantity: 1 },
          { variant_id: "v2", quantity: 1 },
        ],
      },
      keyChannels: ["sc_a"],
      variants: [
        { id: "v1", status: "published", channels: ["sc_a"] },
        { id: "v2", status: "draft", channels: ["sc_a"] },
      ],
    })
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.status).toHaveBeenCalledWith(409)
  })
})

describe("requireLineProductAvailableOnRaise", () => {
  function run(
    opts: {
      quantity: unknown
      cartChannel?: string | null
      status?: string
      channels?: string[]
      lineQty?: number
    } & HoldOpts
  ) {
    const json = jest.fn()
    const res = { status: jest.fn(() => ({ json })) }
    const next = jest.fn()
    const graph = jest.fn(async ({ entity }: { entity: string }) =>
      entity === "cart"
        ? {
            data: [
              {
                sales_channel_id: opts.cartChannel,
                items: [
                  { id: "li1", quantity: opts.lineQty ?? 2, variant_id: "v1" },
                ],
              },
            ],
          }
        : {
            data: [
              {
                id: "v1",
                product: {
                  status: opts.status ?? "published",
                  sales_channels: (opts.channels ?? ["sc_a"]).map((id) => ({
                    id,
                  })),
                },
              },
            ],
          }
    )
    const req = {
      params: { id: "cart_1", line_id: "li1" },
      body: { quantity: opts.quantity },
      scope: holdScope(graph, opts),
    }
    return requireLineProductAvailableOnRaise(
      req as any,
      res as any,
      next
    ).then(() => ({ res, json, next }))
  }

  it("refuses raising the quantity of an unpublished product", async () => {
    const r = await run({ quantity: 3, cartChannel: "sc_a", status: "draft" })
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.status).toHaveBeenCalledWith(409)
    expect(r.json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
  })

  it("refuses a raise when the product left the cart's channel", async () => {
    const r = await run({
      quantity: 3,
      cartChannel: "sc_a",
      channels: ["sc_b"],
    })
    expect(r.res.status).toHaveBeenCalledWith(409)
  })

  it("fails closed when the cart has no channel", async () => {
    const r = await run({ quantity: 3, cartChannel: null })
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.status).toHaveBeenCalledWith(409)
  })

  it("FINAL-03: refuses a raise while the variant is held, allows lowering", async () => {
    const raise = await run({ quantity: 3, cartChannel: "sc_a", held: ["v1"] })
    expect(raise.next).not.toHaveBeenCalled()
    expect(raise.res.status).toHaveBeenCalledWith(409)
    expect(raise.json).toHaveBeenCalledWith(PRODUCT_NOT_AVAILABLE)
    const lower = await run({ quantity: 1, cartChannel: "sc_a", held: ["v1"] })
    expect(lower.next).toHaveBeenCalledTimes(1)
    await expect(
      run({ quantity: 3, cartChannel: "sc_a", storeError: true })
    ).rejects.toThrow("db down")
  })

  it("allows a raise of a published product and any lowering", async () => {
    const ok = await run({ quantity: 3, cartChannel: "sc_a" })
    const lower = await run({
      quantity: 1,
      cartChannel: "sc_a",
      status: "draft",
    })
    const same = await run({ quantity: 2, cartChannel: null, status: "draft" })
    for (const r of [ok, lower, same]) expect(r.next).toHaveBeenCalledTimes(1)
  })
})
