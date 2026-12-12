import type { Locale } from "@/i18n/config"
import { deDoc } from "./content-de"
import { nlDoc } from "./content-nl"
import type { Seller } from "./seller"
import type { LegalDoc, LegalSlug } from "./types"

export { LEGAL_SLUGS, isLegalSlug } from "./types"
export type { LegalDoc, LegalSlug } from "./types"
export { readSeller } from "./seller"

export function legalDoc(
  locale: Locale,
  slug: LegalSlug,
  seller: Seller
): LegalDoc {
  return locale === "de" ? deDoc(slug, seller) : nlDoc(slug, seller)
}

export function legalPath(locale: Locale, slug: LegalSlug): string {
  return `/${locale}/legal/${slug}`
}
