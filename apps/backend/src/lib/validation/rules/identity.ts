import { validateGtin } from "../../supplier/normalise/gtin"
import { SKU_PATTERN } from "../../supplier/quality/rules"
import { blocked, cmp, isBlank, outcome, sorted, type Rule } from "./helpers"

/** Stage 3: identity. SKU and GTIN rules are the PROMPT-004 ones. */

export const identityVariantsMapped: Rule = (i) => {
  if (i.supplier_variants.length === 0 || i.variants.length === 0)
    return blocked("No supplier or Medusa variants to compare.", {
      supplier_variants: i.supplier_variants.length,
      variants: i.variants.length,
    })
  const medusaIds = new Set(i.variants.map((v) => v.id))
  const unmapped: string[] = []
  const unknownTarget: string[] = []
  const bySupplier = new Map<string, string[]>()
  for (const s of i.supplier_variants) {
    if (s.variant_id === null) {
      unmapped.push(s.external_variant_id)
      continue
    }
    if (!medusaIds.has(s.variant_id)) unknownTarget.push(s.external_variant_id)
    const list = bySupplier.get(s.variant_id) ?? []
    list.push(s.external_variant_id)
    bySupplier.set(s.variant_id, list)
  }
  const sharedTargets = sorted(
    [...bySupplier.entries()].filter(([, l]) => l.length > 1).map(([id]) => id)
  )
  const unmappedMedusa = sorted(
    i.variants.map((v) => v.id).filter((id) => !bySupplier.has(id))
  )
  const problems = {
    supplier_variants_unmapped: sorted(unmapped),
    supplier_variants_with_unknown_target: sorted(unknownTarget),
    medusa_variants_with_several_suppliers: sharedTargets,
    medusa_variants_unmapped: unmappedMedusa,
  }
  const bad = Object.values(problems).some((l) => l.length > 0)
  return bad
    ? outcome("failed", "verified", "Variants do not map one to one.", problems)
    : outcome(
        "passed",
        "verified",
        "Every variant maps to exactly one Medusa variant.",
        {
          variants: i.variants.length,
        }
      )
}

export const identitySku: Rule = (i) => {
  if (i.variants.length === 0) return blocked("No variants to check.")
  const invalid: string[] = []
  const seen = new Map<string, string[]>()
  for (const v of i.variants) {
    if (isBlank(v.sku) || !SKU_PATTERN.test(v.sku as string)) {
      invalid.push(v.id)
      continue
    }
    const key = (v.sku as string).toLowerCase()
    seen.set(key, [...(seen.get(key) ?? []), v.id])
  }
  const duplicates = sorted(
    [...seen.values()].filter((l) => l.length > 1).flat()
  )
  return invalid.length > 0 || duplicates.length > 0
    ? outcome(
        "failed",
        "verified",
        "A SKU is missing, malformed or duplicated.",
        {
          invalid_variants: sorted(invalid),
          duplicate_variants: duplicates,
        }
      )
    : outcome("passed", "verified", "All SKUs are valid and unique.", {
        variants: i.variants.length,
      })
}

export const identityGtinValid: Rule = (i) => {
  if (i.supplier_variants.length === 0) return blocked("No supplier variants.")
  const invalid: { variant: string; reason: string }[] = []
  let present = 0
  for (const s of i.supplier_variants) {
    if (isBlank(s.gtin)) continue
    present++
    const r = validateGtin(s.gtin)
    if (!r.ok)
      invalid.push({ variant: s.external_variant_id, reason: r.reason })
  }
  invalid.sort((a, b) => cmp(a.variant, b.variant))
  return invalid.length > 0
    ? outcome("failed", "verified", "A GTIN is invalid.", { invalid })
    : outcome(
        "passed",
        "verified",
        "Every present GTIN has a valid check digit.",
        {
          gtins_checked: present,
        }
      )
}

export const identityNoOpenMatch: Rule = (i) =>
  i.open_match_ids.length > 0
    ? outcome(
        "failed",
        "verified",
        "An open duplicate match needs a decision.",
        {
          match_ids: sorted(i.open_match_ids),
        }
      )
    : outcome("passed", "verified", "No open duplicate match.")

export const identityGtinPresent: Rule = (i) => {
  const without = i.supplier_variants
    .filter((s) => isBlank(s.gtin))
    .map((s) => s.external_variant_id)
  return i.supplier_variants.length > 0 && without.length === 0
    ? outcome("passed", "verified", "Every variant has a GTIN.")
    : outcome(
        "passed_with_warnings",
        "verified",
        "Some variants have no GTIN.",
        {
          variants_without_gtin: sorted(without),
        }
      )
}
