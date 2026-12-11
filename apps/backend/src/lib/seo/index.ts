import { checkCanonicals } from "./canonical"
import { checkDuplicates, type ContentText } from "./duplicates"
import { checkLinks } from "./links"
import {
  checkMetadata,
  completeness,
  type CompletenessReport,
  type MetadataSubject,
} from "./metadata"
import { buildSitemap, type SitemapEntry } from "./sitemap"
import { validateProductJsonLd, type ProductFacts } from "./structured-data"
import {
  SEVERITIES,
  sortFindings,
  type Finding,
  type PageNode,
  type Severity,
  type SiteConfig,
} from "./types"

/**
 * SEO checks (commerce-operations.md section 8.2). Pure: every input is
 * supplied by the caller, nothing is fetched, nothing is written.
 */

export * from "./types"
export * from "./metadata"
export * from "./canonical"
export * from "./sitemap"
export * from "./structured-data"
export * from "./links"
export * from "./duplicates"

export const SEO_RULES_VERSION = "seo-v1"

export type SeoInput = {
  site: SiteConfig
  metadata?: MetadataSubject[]
  pages?: PageNode[]
  /** Whether `pages` is the complete set of the site's pages. */
  graph_complete?: boolean
  content?: ContentText[]
  products?: { facts: ProductFacts; jsonld: unknown }[]
}

export type SeoReport = {
  rules_version: typeof SEO_RULES_VERSION
  findings: Finding[]
  counts: Record<Severity, number>
  completeness: CompletenessReport[]
  sitemap: SitemapEntry[]
}

export function runSeoChecks(input: SeoInput): SeoReport {
  const site = { hosts: input.site.hosts.map((h) => h.toLowerCase()) }
  const pages = input.pages ?? []
  const findings: Finding[] = [...checkMetadata(input.metadata ?? [])]
  let sitemap: SitemapEntry[] = []
  if (pages.length) {
    findings.push(
      ...checkCanonicals(pages, site),
      ...checkLinks(pages, site, {
        graph_complete: input.graph_complete ?? false,
      })
    )
    const built = buildSitemap(pages, site)
    findings.push(...built.findings)
    sitemap = built.entries
  }
  findings.push(...checkDuplicates(input.content ?? []))
  for (const p of input.products ?? []) {
    findings.push(...validateProductJsonLd(p.jsonld, p.facts))
  }
  const sorted = sortFindings(findings)
  const counts = Object.fromEntries(
    SEVERITIES.map((s) => [s, sorted.filter((f) => f.severity === s).length])
  ) as Record<Severity, number>
  return {
    rules_version: SEO_RULES_VERSION,
    findings: sorted,
    counts,
    completeness: (input.metadata ?? []).map(completeness),
    sitemap,
  }
}
