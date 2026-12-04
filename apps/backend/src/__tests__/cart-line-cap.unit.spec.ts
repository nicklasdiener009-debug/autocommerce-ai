type ItemsInput = {
  cart_id: string
  items: { variant_id: string; quantity: number }[]
}
type PricingInput = { id: string; items: ItemsInput["items"] }
type Hook = (
  args: { input: ItemsInput },
  ctx: { container: object }
) => Promise<void>

let validate: Hook
const pricingQuantities = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  addToCartWorkflow: {
    hooks: {
      validate: (hook: Hook) => {
        validate = hook
      },
    },
  },
  getLineItemPricingQuantitiesStep: (input: PricingInput) =>
    pricingQuantities(input),
}))

// Run the composition with plain inputs. HTTP integration tests exercise the
// actual Medusa workflow, line matching and locking.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  WorkflowResponse: class {
    constructor(public result: number[]) {}
  },
  createWorkflow:
    (_name: string, compose: (input: PricingInput) => { result: number[] }) =>
    () => ({
      run: async ({ input }: { input: PricingInput }) => compose(input),
    }),
}))

require("../workflows/hooks/cart-line-cap")

const input = {
  cart_id: "cart_a",
  items: [{ variant_id: "variant_a", quantity: 1 }],
}

describe("cart line quantity hook", () => {
  it("uses the current cart and accepts merged quantities at both limits", async () => {
    pricingQuantities.mockReturnValue([1, 10])
    await expect(
      validate({ input }, { container: {} })
    ).resolves.toBeUndefined()
    expect(pricingQuantities).toHaveBeenLastCalledWith({
      id: input.cart_id,
      items: input.items,
    })
  })

  it.each([0, 1.5, 11])("rejects merged quantity %s", async (quantity) => {
    pricingQuantities.mockReturnValue([1, quantity])
    await expect(validate({ input }, { container: {} })).rejects.toMatchObject({
      code: "invalid_quantity",
    })
  })
})
