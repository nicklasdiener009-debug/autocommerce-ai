import { addStoreToPricingContext, rejectSalesChannelChange } from ".."

type Hook = (args: { salesChannel: { id: string } }) => { output: unknown }

let pricingContextHook: Hook
jest.mock("@medusajs/medusa/core-flows", () => ({
  createCartWorkflow: {
    hooks: {
      setPricingContext: (hook: Hook) => {
        pricingContextHook = hook
      },
    },
  },
}))

require("../../../workflows/hooks/create-cart-pricing")

const warn = jest.fn()
const next = jest.fn()

function productRequest(channels: string[], pricingContext?: object) {
  return {
    publishable_key_context: { key: "pk_test", sales_channel_ids: channels },
    pricingContext,
    scope: { resolve: () => ({ warn }) },
  } as any
}

beforeEach(() => {
  warn.mockClear()
  next.mockClear()
})

describe("addStoreToPricingContext", () => {
  const medusa = { region_id: "reg_nl", currency_code: "eur" }

  it("adds the key's only sales channel and keeps Medusa's context", () => {
    const req = productRequest(["sc_a"], { ...medusa })
    addStoreToPricingContext(req, {} as any, next)
    expect(req.pricingContext).toEqual({ ...medusa, sales_channel_id: "sc_a" })
    expect(next).toHaveBeenCalledWith()
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([[["sc_a", "sc_b"]], [[]]])(
    "leaves the context alone and logs for channels %j",
    (channels) => {
      const req = productRequest(channels, { ...medusa })
      addStoreToPricingContext(req, {} as any, next)
      expect(req.pricingContext).toEqual(medusa)
      expect(next).toHaveBeenCalledWith()
      expect(warn).toHaveBeenCalledWith(
        `[store-pricing] store_price.ambiguous_key sales_channels=${channels.length}`
      )
    }
  )

  it("does nothing when no price was requested", () => {
    const req = productRequest(["sc_a"])
    addStoreToPricingContext(req, {} as any, next)
    expect(req.pricingContext).toBeUndefined()
    expect(next).toHaveBeenCalledWith()
  })
})

describe("rejectSalesChannelChange", () => {
  const run = (body: unknown) => {
    const json = jest.fn()
    const status = jest.fn(() => ({ json }))
    rejectSalesChannelChange({ body } as any, { status } as any, next)
    return { status, json }
  }

  it.each(["sc_b", null, ""])("refuses sales_channel_id %j", (id) => {
    const { status, json } = run({
      email: "a@example.com",
      sales_channel_id: id,
    })
    expect(status).toHaveBeenCalledWith(400)
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "sales_channel_not_allowed" })
    )
    expect(next).not.toHaveBeenCalled()
  })

  it.each([undefined, {}, { email: "a@example.com" }])(
    "passes the body %j",
    (body) => {
      const { status } = run(body)
      expect(status).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledWith()
    }
  )
})

describe("create-cart pricing hook", () => {
  it("prices the first items with the cart's sales channel", () => {
    expect(pricingContextHook({ salesChannel: { id: "sc_a" } }).output).toEqual(
      { sales_channel_id: "sc_a" }
    )
  })
})
