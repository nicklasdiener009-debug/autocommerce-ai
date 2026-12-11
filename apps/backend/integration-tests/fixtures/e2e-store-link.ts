import type { ExecArgs } from "@medusajs/framework/types"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"

/**
 * E2E fixture only (AG-007-12): links a product to a store's sales channel
 * in-process, standing in for a governed publication. Medusa's admin routes
 * refuse that link (403 `store_channels_managed`), and the seeded demo
 * products have no supplier link, so they cannot go through the launch
 * package flow. Lives under integration-tests/, so it is not part of the
 * backend build, and it runs only with AC_E2E_FIXTURES=1 outside production.
 *
 *   medusa exec ./integration-tests/fixtures/e2e-store-link.ts <channel_id> <product_id>
 */
const ID = /^[A-Za-z0-9_]{1,128}$/

export default async function e2eStoreLink({ container, args }: ExecArgs) {
  if (
    process.env.AC_E2E_FIXTURES !== "1" ||
    process.env.NODE_ENV === "production"
  )
    throw new Error(
      "e2e-store-link runs only with AC_E2E_FIXTURES=1 outside production"
    )
  const [channel_id, product_id] = args ?? []
  if (!ID.test(channel_id ?? "") || !ID.test(product_id ?? ""))
    throw new Error("usage: e2e-store-link <channel_id> <product_id>")
  await linkProductsToSalesChannelWorkflow(container).run({
    input: { id: channel_id, add: [product_id] },
  })
}
