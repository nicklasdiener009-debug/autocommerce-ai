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

/** EU online dispute resolution platform. Verify the link is still live before launch. */
export const ODR_URL = "https://ec.europa.eu/consumers/odr"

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
