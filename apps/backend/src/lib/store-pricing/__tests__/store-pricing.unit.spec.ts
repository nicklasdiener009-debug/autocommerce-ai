import {
  addStoreToPricingContext,
  AMBIGUOUS_KEY_EVENT,
  cartPricingContext,
  rejectSalesChannelChange,
  SALES_CHANNEL_NOT_ALLOWED,
  storeChannel,
} from ".."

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
