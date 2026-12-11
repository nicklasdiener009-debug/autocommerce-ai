import { CHECKS, type CheckId } from "../checks"
import type { CheckResult, ValidationInputs } from "../types"
import { dataNotQuarantined, dataQualityScore, dataResearchClear } from "./data"
import {
  contentCleanText,
  contentClaims,
  contentLocalesComplete,
  contentVariantOptions,
} from "./content"
import { toResult, type Rule } from "./helpers"
import {
  identityGtinPresent,
  identityGtinValid,
  identityNoOpenMatch,
  identitySku,
  identityVariantsMapped,
} from "./identity"
import { imagesValid } from "./images"
import {
  inventoryAllVariants,
  inventoryAvailable,
  inventoryManaged,
} from "./inventory"
import { legalChecks } from "./legal"
import { marketCategory, marketPrices } from "./market"
import { presentationImages, presentationLocales } from "./presentation"
import { shippingCost, shippingOption } from "./shipping"
import {
  supplierActive,
  supplierHealth,
  supplierProvenance,
  supplierRecentRuns,
} from "./supplier"

export { readiness } from "./readiness"
export { CLAIM_TERMS, screenClaims } from "./claims"

/** Checks another worker (commercial) or `readiness()` produces. */
type ExternalCheckId =
  | "commercial.no_pending_alert"
  | "commercial.margin"
  | "commercial.no_promotion"
  | "readiness.all_mandatory"
export type RuleCheckId = Exclude<CheckId, ExternalCheckId>

/** Compile-time exhaustive: a new catalogue entry fails typecheck until ruled. */
const RULES: Record<RuleCheckId, Rule> = {
  "data.not_quarantined": dataNotQuarantined,
  "data.quality_score": dataQualityScore,
  "data.research_clear": dataResearchClear,
  "supplier.active": supplierActive,
  "supplier.recent_runs": supplierRecentRuns,
  "supplier.provenance": supplierProvenance,
  "supplier.health": supplierHealth,
  "identity.variants_mapped": identityVariantsMapped,
  "identity.sku": identitySku,
  "identity.gtin_valid": identityGtinValid,
  "identity.no_open_match": identityNoOpenMatch,
  "identity.gtin_present": identityGtinPresent,
  "content.locales_complete": contentLocalesComplete,
  "content.variant_options": contentVariantOptions,
  "content.clean_text": contentCleanText,
  "content.claims": contentClaims,
  "images.valid": imagesValid,
  "market.prices": marketPrices,
  "market.category": marketCategory,
  "inventory.managed": inventoryManaged,
  "inventory.available": inventoryAvailable,
  "inventory.all_variants": inventoryAllVariants,
  "shipping.option": shippingOption,
  "shipping.cost": shippingCost,
  "legal.safety": legalChecks.safety,
  "legal.legal": legalChecks.legal,
  "legal.ip": legalChecks.ip,
  "presentation.images": presentationImages,
  "presentation.locales": presentationLocales,
}

/**
 * One result per catalogue check except `commercial.*` and
 * `readiness.all_mandatory`, in catalogue order. Pure: reads `inputs` only
 * (time comes from `inputs.now`).
 */
export function evaluateRules(inputs: ValidationInputs): CheckResult[] {
  return (Object.keys(CHECKS) as CheckId[])
    .filter((id): id is RuleCheckId => id in RULES)
    .map((id) => toResult(id, RULES[id](inputs)))
}
