import { MedusaError } from "@medusajs/framework/utils"
import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  addToCartWorkflow,
  getLineItemPricingQuantitiesStep,
  type GetLineItemPricingQuantitiesStepInput,
} from "@medusajs/medusa/core-flows"
import { MAX_LINE_QUANTITY } from "../../api/store/ac/validation"

// Reuse the same merge rules Medusa applies when pricing a cart addition,
// including metadata, custom prices and repeated items within one request.
const getMergedQuantities = createWorkflow(
  "ac-get-merged-cart-line-quantities",
  (input: GetLineItemPricingQuantitiesStepInput) =>
    new WorkflowResponse(getLineItemPricingQuantitiesStep(input))
)

// Medusa acquires the cart lock before validate and releases it after applying
// the addition. A concurrent add therefore checks the last committed quantity.
addToCartWorkflow.hooks.validate(async ({ input }, { container }) => {
  const { result } = await getMergedQuantities(container).run({
    input: { id: input.cart_id, items: input.items },
  })
  if (
    result.some(
      (quantity) =>
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > MAX_LINE_QUANTITY
    )
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}`,
      "invalid_quantity"
    )
  }
})
