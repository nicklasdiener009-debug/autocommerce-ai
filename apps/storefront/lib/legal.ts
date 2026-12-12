import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import { deDoc } from "./legal-content/content-de"
import { nlDoc } from "./legal-content/content-nl"
import type { Seller } from "./legal-content/seller"
import type { LegalDoc } from "./legal-content/types"

/** EU legal pages. Texts are DRAFTS (lib/legal-content); counsel must review before any real sale. */
export const legalPages = [
  "terms",
  "privacy",
  "imprint",
  "withdrawal",
  "withdrawal-form",
  "shipping",
  "cookies",
  "faq",
  "returns",
] as const
export type LegalPage = (typeof legalPages)[number]

export function isLegalPage(value: string): value is LegalPage {
  return (legalPages as readonly string[]).includes(value)
}

// No ODR platform link: the EU platform closed in July 2025 and the linking
// duty was repealed. Counsel to confirm (see docs/i18n/native-speaker-review.md).

export function legalHref(locale: string, page: LegalPage): string {
  return `/${locale}/legal/${page}`
}

export function legalDoc(
  locale: Locale,
  page: LegalPage,
  seller: Seller
): LegalDoc {
  return locale === "de" ? deDoc(page, seller) : nlDoc(page, seller)
}

export function legalTitle(dict: Dictionary, page: LegalPage): string {
  const l = dict.legal
  return {
    terms: l.terms,
    privacy: l.privacy,
    imprint: l.imprint,
    withdrawal: l.withdrawal,
    "withdrawal-form": l.withdrawalFormLink,
    shipping: l.shipping,
    cookies: l.cookies,
    faq: l.faq,
    returns: l.returns,
  }[page]
}
