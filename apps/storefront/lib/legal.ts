import type { Dictionary } from "@/i18n/types"

/** EU legal pages. Texts are PLACEHOLDERS (see i18n legal.*Body); owner/counsel supply the real ones. */
export const legalPages = [
  "terms",
  "privacy",
  "imprint",
  "withdrawal",
  "withdrawal-form",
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

export function legalCopy(dict: Dictionary, page: LegalPage) {
  const l = dict.legal
  switch (page) {
    case "terms":
      return { title: l.terms, body: l.termsBody }
    case "privacy":
      return { title: l.privacy, body: l.privacyBody }
    case "imprint":
      return { title: l.imprint, body: l.imprintBody }
    case "withdrawal":
      return { title: l.withdrawal, body: l.withdrawalBody }
    case "withdrawal-form":
      return { title: l.withdrawalFormLink, body: l.withdrawalFormBody }
  }
}
