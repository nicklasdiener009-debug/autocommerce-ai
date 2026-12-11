import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { createCartWorkflow } from "@medusajs/medusa/core-flows"

// Medusa leaves the sales channel out of the price context only when a cart is
// created with items; adding or changing a line already includes it
// (PROMPT-007 spike, section 1). EXPERIMENT, see src/lib/store-pricing.
createCartWorkflow.hooks.setPricingContext(
  ({ salesChannel }) => new StepResponse({ sales_channel_id: salesChannel.id })
)
