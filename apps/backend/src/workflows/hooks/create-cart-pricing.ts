import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { createCartWorkflow } from "@medusajs/medusa/core-flows"
import { cartPricingContext } from "../../lib/store-pricing"

// A cart created with items is priced without its sales channel in Medusa
// 2.23.0; adding or changing a line already includes it (product-lifecycle.md
// section 7.2). A hook takes one handler: this is the only one on it.
createCartWorkflow.hooks.setPricingContext(
  (input) => new StepResponse(cartPricingContext(input))
)
