/**
 * Check catalogue of `validation-v1` (product-lifecycle.md section 7.1). The
 * IDs are stored with every result: never rename or reuse one.
 */
export const STAGES = {
  data: 1,
  supplier: 2,
  identity: 3,
  image_content: 4,
  market: 5,
  commercial: 6,
  inventory: 7,
  shipping: 8,
  legal: 9,
  presentation: 10,
  readiness: 11,
} as const
export type Stage = (typeof STAGES)[keyof typeof STAGES]

/** `mandatory: false` checks can only pass or warn. */
export const CHECKS = {
  "data.not_quarantined": { stage: 1, mandatory: true },
  "data.quality_score": { stage: 1, mandatory: true },
  "data.research_clear": { stage: 1, mandatory: true },
  "supplier.active": { stage: 2, mandatory: true },
  "supplier.recent_runs": { stage: 2, mandatory: true },
  "supplier.provenance": { stage: 2, mandatory: true },
  "supplier.health": { stage: 2, mandatory: false },
  "identity.variants_mapped": { stage: 3, mandatory: true },
  "identity.sku": { stage: 3, mandatory: true },
  "identity.gtin_valid": { stage: 3, mandatory: true },
  "identity.no_open_match": { stage: 3, mandatory: true },
  "identity.gtin_present": { stage: 3, mandatory: false },
  "content.locales_complete": { stage: 4, mandatory: true },
  "content.variant_options": { stage: 4, mandatory: true },
  "content.clean_text": { stage: 4, mandatory: true },
  "content.claims": { stage: 4, mandatory: true },
  "images.valid": { stage: 4, mandatory: true },
  "market.prices": { stage: 5, mandatory: true },
  "market.category": { stage: 5, mandatory: true },
  "commercial.no_pending_alert": { stage: 6, mandatory: true },
  "commercial.margin": { stage: 6, mandatory: true },
  "commercial.no_promotion": { stage: 6, mandatory: true },
  "inventory.managed": { stage: 7, mandatory: true },
  "inventory.available": { stage: 7, mandatory: true },
  "inventory.all_variants": { stage: 7, mandatory: false },
  "shipping.option": { stage: 8, mandatory: true },
  "shipping.cost": { stage: 8, mandatory: true },
  "legal.safety": { stage: 9, mandatory: true },
  "legal.legal": { stage: 9, mandatory: true },
  "legal.ip": { stage: 9, mandatory: true },
  "presentation.images": { stage: 10, mandatory: true },
  "presentation.locales": { stage: 10, mandatory: true },
  "readiness.all_mandatory": { stage: 11, mandatory: true },
} as const satisfies Record<string, { stage: Stage; mandatory: boolean }>

export type CheckId = keyof typeof CHECKS
