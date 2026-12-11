/**
 * SEO check types (commerce-operations.md section 8.2, pure, frozen v1).
 * Every check works over supplied data only: nothing is fetched or crawled,
 * and nothing writes to the storefront.
 */

export const SEO_LOCALES = ["nl", "de", "en"] as const
export type SeoLocale = (typeof SEO_LOCALES)[number]

export const SEVERITIES = ["error", "warning", "info"] as const
export type Severity = (typeof SEVERITIES)[number]

export type FindingSubject = {
  type: "product" | "page" | "sitemap" | "jsonld"
  id: string
}

export type Finding = {
  code: string
  severity: Severity
  subject: FindingSubject
  locale: SeoLocale | null
  message: string
  /** Small, non-personal context (lengths, ids, urls of the site itself). */
  details?: Record<string, string | number | boolean | null>
}

export function finding(
  code: string,
  severity: Severity,
  subject: FindingSubject,
  message: string,
  locale: SeoLocale | null = null,
  details?: Finding["details"]
): Finding {
  return details
    ? { code, severity, subject, locale, message, details }
    : { code, severity, subject, locale, message }
}

const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0,
  warning: 1,
  info: 2,
}

/** Deterministic order: severity, subject, locale, code. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.subject.type.localeCompare(b.subject.type) ||
      a.subject.id.localeCompare(b.subject.id) ||
      (a.locale ?? "").localeCompare(b.locale ?? "") ||
      a.code.localeCompare(b.code)
  )
}

/** Collapses whitespace and trims; lengths are counted in code points. */
export function normaliseText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim()
}

export function charLength(value: string): number {
  return Array.from(value).length
}

/** A page of the site, as supplied by the caller (storefront route table or export). */
export type PageNode = {
  id: string
  /** Absolute URL of the page. */
  url: string
  /** Last known HTTP status of the page in the supplied snapshot. */
  status: number
  indexable: boolean
  locale: SeoLocale | null
  canonical?: string | null
  redirect_to?: string | null
  updated_at?: string | null
  /** Alternate locale versions of this page (hreflang). */
  alternates?: { locale: SeoLocale; url: string }[]
  links: { href: string; nofollow?: boolean }[]
  /** The home page; it needs no inbound links. */
  is_root?: boolean
}

export type SiteConfig = {
  /** Hosts that belong to the site, lower case. */
  hosts: string[]
}

/** Every finding code the checks can emit (seo-v1). */
export const SEO_FINDING_CODES = [
  "canonical_chain",
  "canonical_foreign_host",
  "canonical_has_credentials",
  "canonical_has_fragment",
  "canonical_has_port",
  "canonical_has_query",
  "canonical_indexable_duplicate",
  "canonical_missing",
  "canonical_not_absolute",
  "canonical_not_https",
  "canonical_target_not_indexable",
  "canonical_target_unknown",
  "content_duplicate",
  "content_near_duplicate",
  "content_thin",
  "description_missing",
  "description_placeholder",
  "description_same_as_title",
  "description_too_long",
  "description_too_short",
  "hreflang_not_reciprocal",
  "jsonld_brand_mismatch",
  "jsonld_currency_mismatch",
  "jsonld_gtin_unverified",
  "jsonld_image_missing",
  "jsonld_image_not_https",
  "jsonld_invalid",
  "jsonld_missing_name",
  "jsonld_name_mismatch",
  "jsonld_offer_missing",
  "jsonld_price_mismatch",
  "jsonld_price_unverified",
  "jsonld_sku_mismatch",
  "jsonld_unverified_availability",
  "jsonld_unverified_rating",
  "jsonld_url_mismatch",
  "link_broken",
  "link_insecure",
  "link_malformed",
  "link_target_unverified",
  "link_to_noindex",
  "link_to_redirect",
  "locale_missing",
  "locale_untranslated",
  "orphan_page",
  "redirect_chain",
  "redirect_loop",
  "sitemap_alternate_invalid",
  "sitemap_duplicate_loc",
  "sitemap_lastmod_invalid",
  "sitemap_too_many_urls",
  "sitemap_url_invalid",
  "title_all_caps",
  "title_duplicate",
  "title_keyword_stuffing",
  "title_missing",
  "title_placeholder",
  "title_too_long",
  "title_too_short",
] as const
export type SeoFindingCode = (typeof SEO_FINDING_CODES)[number]
