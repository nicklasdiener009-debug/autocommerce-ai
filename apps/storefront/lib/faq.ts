import type { Locale } from "@/i18n/config"
import { deFaq } from "./faq-content/content-de"
import { nlFaq } from "./faq-content/content-nl"
import type { Seller } from "./legal-content/seller"
import type { LegalDoc } from "./legal-content/types"

/** Storefront FAQ (B166-01). One section per question; sources are cited in lib/faq-content. */
export function faqDoc(locale: Locale, seller: Seller): LegalDoc {
  return locale === "de" ? deFaq(seller) : nlFaq(seller)
}

export function faqHref(locale: string): string {
  return `/${locale}/faq`
}
