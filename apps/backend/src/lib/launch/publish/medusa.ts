import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  batchPriceListPricesWorkflow,
  linkProductsToSalesChannelWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import { LIFECYCLE_MODULE } from "../../../modules/lifecycle"
import type LifecycleModuleService from "../../../modules/lifecycle/service"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
} from "../../../modules/store-launch/setup"
import type StoreLaunchModuleService from "../../../modules/store-launch/service"
import { formatLog } from "../../log"
import { pauseStatus } from "../../ops/pause-guard"
import type { SafeLogger } from "../../supplier/contract"
import { medusaLock } from "../../supplier/orchestrator/lock"
import { containerValidationDeps } from "../../validation/run/medusa"
import type { CataloguePort, LaunchDeps } from "./ports"

/**
 * Real wiring of launch and publication: Medusa core workflows for the
 * product's links and status, the store_launch service for store prices.
 */

export function containerCatalogue(container: MedusaContainer): CataloguePort {
  const query = () => container.resolve(ContainerRegistrationKeys.QUERY)
  return {
    async product(product_id) {
      const { data } = await query().graph({
        entity: "product",
        fields: ["id", "status", "sales_channels.id"],
        filters: { id: product_id },
      })
      const p = data[0] as any
      if (!p) return null
      return {
        status: String(p.status),
        channel_ids: (p.sales_channels ?? [])
          .map((c: any) => c?.id)
          .filter(Boolean),
      }
    },
    async contentFacts(product_id) {
      const { data } = await query().graph({
        entity: "product",
        fields: [
          "id",
          "images.url",
          "images.metadata",
          "variants.id",
          "variants.weight",
          "variants.length",
          "variants.width",
          "variants.height",
        ],
        filters: { id: product_id },
      })
      const p = data[0] as any
      if (!p) return null
      const n = (v: unknown) => (v == null ? null : Number(v))
      return {
        images: (p.images ?? []).map((i: any) => ({
          url: String(i.url),
          alt: typeof i.metadata?.alt === "string" ? i.metadata.alt : null,
        })),
        variants: (p.variants ?? []).map((v: any) => ({
          id: v.id,
          weight_g: n(v.weight),
          length_mm: n(v.length),
          width_mm: n(v.width),
          height_mm: n(v.height),
        })),
      }
    },
    async setStorePrices(store, prices) {
      if (!prices.length) return
      await storeSetup(container).setStorePrices(
        store.id,
        prices.map((p) => ({
          variant_id: p.variant_id,
          amount: p.amount,
          currency: "eur",
        }))
      )
    },
    async removeStorePrices(store, variant_ids) {
      if (!variant_ids.length) return
      const { data: variants } = await query().graph({
        entity: "variant",
        fields: ["id", "price_set.id"],
        filters: { id: variant_ids },
      })
      const sets = new Set(
        (variants as any[]).map((v) => v?.price_set?.id).filter(Boolean)
      )
      const pricing = container.resolve(Modules.PRICING)
      const rows = await pricing.listPrices(
        { price_list_id: [store.price_list_id] } as any,
        { relations: ["price_set"], take: null } as any
      )
      const ids = (rows as any[])
        .filter((p) => sets.has(p.price_set_id ?? p.price_set?.id))
        .map((p) => p.id)
      if (!ids.length) return
      await batchPriceListPricesWorkflow(container).run({
        input: {
          data: {
            id: store.price_list_id,
            create: [],
            update: [],
            delete: ids,
          },
        },
      })
    },
    async link(product_id, sales_channel_id) {
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: sales_channel_id, add: [product_id] },
      })
    },
    async unlink(product_id, sales_channel_id) {
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: sales_channel_id, remove: [product_id] },
      })
    },
    async setStatus(product_id, status) {
      await updateProductsWorkflow(container).run({
        input: { selector: { id: product_id }, update: { status } },
      })
    },
  }
}

function launchLogger(container: MedusaContainer): SafeLogger {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  return {
    info: (code, fields = {}) => logger.info(formatLog("launch", code, fields)),
    warn: (code, fields = {}) => logger.warn(formatLog("launch", code, fields)),
  }
}

export function containerLaunchDeps(container: MedusaContainer): LaunchDeps {
  return {
    validation: containerValidationDeps(container),
    stores: container.resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE),
    inspectStore: (store_id) => storeSetup(container).inspectStore(store_id),
    lifecycle: container.resolve<LifecycleModuleService>(LIFECYCLE_MODULE),
    catalogue: containerCatalogue(container),
    lock: medusaLock(container),
    logger: launchLogger(container),
    now: () => new Date(),
    pauseStatus: pauseStatus(container),
  }
}
