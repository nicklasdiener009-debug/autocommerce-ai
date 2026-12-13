import type { ExecArgs, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { deleteProductsWorkflow } from "@medusajs/medusa/core-flows"
import { acEnvironment } from "../lib/ops/governance-port"
import { DEMO_PRODUCTS } from "./demo-catalogue"

/**
 * Staging data cleanup (B137-05). Removes what the demo seed and test
 * sessions leave behind, so `seed:demo` can rebuild a clean demo:
 * - the demo catalogue products (exact `DEMO_PRODUCTS` handles, nothing
 *   else) and their nl-NL/de-DE translations;
 * - open carts (never completed) in the sales channels that sell demo
 *   products, untouched for `cartAgeHours` (default 24).
 * Never touches orders, payments, invoices, ledger rows, customers, stores,
 * channels or keys (fiscal retention; the seed reuses stores and keys).
 *
 * Dry run by default: prints what it would remove. It deletes only with
 * `CLEANUP_CONFIRM=delete-demo-data`, and refuses on AC_ENVIRONMENT
 * production (or a misconfigured production host).
 *
 * Run: CLEANUP_CONFIRM=delete-demo-data pnpm --filter @autocommerce/backend cleanup:staging
 */

export const CLEANUP_CONFIRM_VALUE = "delete-demo-data"
const ALLOWED = new Set(["development", "test", "staging"])

export type CleanupPlan = {
  environment: string
  applied: boolean
  product_ids: string[]
  translation_ids: string[]
  cart_ids: string[]
}

export class CleanupRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CleanupRefused"
  }
}

export async function cleanupStagingData(
  container: MedusaContainer,
  options: {
    apply?: boolean
    cartAgeHours?: number
    env?: Record<string, string | undefined>
    now?: Date
  } = {}
): Promise<CleanupPlan> {
  const environment = acEnvironment(options.env ?? process.env)
  if (!ALLOWED.has(environment))
    throw new CleanupRefused(
      `cleanup refuses to run in environment "${environment}"`
    )
  const hours = options.cartAgeHours ?? 24
  if (!Number.isFinite(hours) || hours < 1)
    throw new CleanupRefused("cartAgeHours must be at least 1")

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const translationModule = container.resolve(Modules.TRANSLATION) as any
  const cartModule = container.resolve(Modules.CART) as any

  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "sales_channels.id",
      "variants.id",
      "options.id",
      "options.values.id",
    ],
    filters: { handle: DEMO_PRODUCTS.map((p) => p.handle) },
  })
  const product_ids = (products as any[]).map((p) => p.id)
  const referenceIds = (products as any[]).flatMap((p) => [
    p.id,
    ...(p.variants ?? []).map((v: any) => v.id),
    ...(p.options ?? []).flatMap((o: any) => [
      o.id,
      ...(o.values ?? []).map((v: any) => v.id),
    ]),
  ])
  const translations = referenceIds.length
    ? await translationModule.listTranslations(
        { reference_id: referenceIds },
        { take: null, select: ["id"] }
      )
    : []
  const translation_ids = (translations as any[]).map((t) => t.id)

  const channelIds = [
    ...new Set(
      (products as any[]).flatMap((p) =>
        (p.sales_channels ?? []).map((c: any) => c?.id).filter(Boolean)
      )
    ),
  ]
  const cutoff = new Date(
    (options.now ?? new Date()).getTime() - hours * 3600 * 1000
  )
  const carts = channelIds.length
    ? await cartModule.listCarts(
        {
          sales_channel_id: channelIds,
          completed_at: null,
          updated_at: { $lt: cutoff },
        },
        { take: null, select: ["id"] }
      )
    : []
  const cart_ids = (carts as any[]).map((c) => c.id)

  const plan: CleanupPlan = {
    environment,
    applied: false,
    product_ids,
    translation_ids,
    cart_ids,
  }
  if (!options.apply) return plan

  if (cart_ids.length) await cartModule.softDeleteCarts(cart_ids)
  if (translation_ids.length)
    await translationModule.deleteTranslations(translation_ids)
  if (product_ids.length)
    await deleteProductsWorkflow(container).run({
      input: { ids: product_ids },
    })
  return { ...plan, applied: true }
}

export default async function cleanupStagingScript({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const apply = process.env.CLEANUP_CONFIRM === CLEANUP_CONFIRM_VALUE
  const plan = await cleanupStagingData(container, {
    apply,
    cartAgeHours: process.env.CLEANUP_CART_AGE_HOURS
      ? Number(process.env.CLEANUP_CART_AGE_HOURS)
      : undefined,
  })
  logger.info(
    `[cleanup-staging] ${plan.applied ? "removed" : "dry run, would remove"}: products=${plan.product_ids.length} translations=${plan.translation_ids.length} carts=${plan.cart_ids.length} (environment ${plan.environment})`
  )
  if (!plan.applied)
    logger.info(
      `[cleanup-staging] set CLEANUP_CONFIRM=${CLEANUP_CONFIRM_VALUE} to delete`
    )
}
