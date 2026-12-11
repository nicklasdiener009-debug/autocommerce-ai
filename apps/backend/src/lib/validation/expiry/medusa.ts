import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { LIFECYCLE_MODULE } from "../../../modules/lifecycle"
import type LifecycleModuleService from "../../../modules/lifecycle/service"
import {
  PRODUCT_VALIDATION_MODULE,
  type ProductValidationModuleService,
} from "../../../modules/product-validation"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { formatLog } from "../../log"
import type { LifecycleActor } from "../../research/ports"
import type { SafeLogger } from "../../supplier/contract"
import { containerValidationDeps } from "../run/medusa"
import {
  checkLinks,
  inBackground,
  type ExpiryLinks,
  type SweepDeps,
} from "./sweep"

/** Wiring of the expiry check to the real modules, and its two hooks. */

const STATE_VALIDATED = 5

/** Lifecycle actor of the sweep job and the hooks. */
export const EXPIRY_ACTOR: LifecycleActor = {
  actor_type: "system",
  actor_id: "validation-expiry",
}

export function containerExpiryLinks(container: MedusaContainer): ExpiryLinks {
  const lifecycle = container.resolve<LifecycleModuleService>(LIFECYCLE_MODULE)
  const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
  const inState5 = async (ids: string[]) => {
    const states = await lifecycle.currentStates(ids)
    return ids.filter((id) => states.get(id) === STATE_VALIDATED)
  }
  return {
    // From lifecycle events, not supplier links: a deleted link must expire too.
    async validated(after, take) {
      const events = await lifecycle.listLifecycleEventRecords(
        { to: STATE_VALIDATED, ...(after && { link_id: { $gt: after } }) },
        {
          select: ["id", "link_id"],
          order: { link_id: "ASC", id: "ASC" },
          take,
        }
      )
      const ids = [...new Set(events.map((e) => e.link_id))]
      return {
        link_ids: await inState5(ids),
        next: events.length < take ? null : ids[ids.length - 1],
      }
    },
    async validatedOfSupplier(supplier_id) {
      const rows: { id: string }[] = await catalogue.listSupplierProductLinks(
        { supplier_id },
        { select: ["id"], order: { id: "ASC" }, take: null }
      )
      return inState5(rows.map((l) => l.id))
    },
    async ofVariant(supplier_id, external_variant_id) {
      const owner = (
        await catalogue.findVariantOwners(supplier_id, [external_variant_id])
      ).get(external_variant_id)
      if (!owner) return null
      const links = await catalogue.findProductLinks(supplier_id, [owner])
      return links.get(owner)?.id ?? null
    },
  }
}

function expiryLogger(container: MedusaContainer): SafeLogger {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  return {
    info: (code, fields = {}) =>
      logger.info(formatLog("validation", code, fields)),
    warn: (code, fields = {}) =>
      logger.warn(formatLog("validation", code, fields)),
  }
}

export function containerSweepDeps(container: MedusaContainer): SweepDeps {
  return {
    ...containerValidationDeps(container),
    store: container.resolve<ProductValidationModuleService>(
      PRODUCT_VALIDATION_MODULE
    ),
    links: containerExpiryLinks(container),
    logger: expiryLogger(container),
  }
}

/**
 * Both hooks return at once and never throw: whatever they miss is found by
 * the sweep, and the eligibility read refuses a stale run meanwhile.
 */
const hook = (
  container: MedusaContainer,
  supplier_id: string,
  linksOf: (links: ExpiryLinks) => Promise<string[]>
) =>
  inBackground(
    async () => {
      const deps = containerSweepDeps(container)
      await checkLinks(deps, await linksOf(deps.links), { actor: EXPIRY_ACTOR })
    },
    (code) =>
      expiryLogger(container).warn("validation_expiry.hook_failed", {
        supplier_id,
        code,
      })
  )

/** After a finished sync run: the supplier's links in state 5. */
export const checkAfterSync = (
  container: MedusaContainer,
  supplier_id: string
) => hook(container, supplier_id, (l) => l.validatedOfSupplier(supplier_id))

/** After an accepted cost alert: the link that owns the variant. */
export const checkAfterCostAlert = (
  container: MedusaContainer,
  alert: { supplier_id: string; external_variant_id: string }
) =>
  hook(container, alert.supplier_id, async (l) => {
    const id = await l.ofVariant(alert.supplier_id, alert.external_variant_id)
    return id ? [id] : []
  })
