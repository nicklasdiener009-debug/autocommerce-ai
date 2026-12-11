import { normaliseUrl, parseUrl } from "./canonical"
import {
  finding,
  type Finding,
  type PageNode,
  type SeoLocale,
  type SiteConfig,
} from "./types"

/**
 * Sitemap entry generation (section 8.2). Only pages that answer 200, are
 * indexable, are on the site's hosts over https and are their own canonical
 * get an entry. Nothing is written anywhere: the caller decides what to do
 * with the entries or the rendered XML.
 */

/** The sitemaps.org protocol limit per file. */
export const SITEMAP_MAX_URLS = 50000

export type SitemapEntry = {
  loc: string
  lastmod: string | null
  alternates: { hreflang: SeoLocale; href: string }[]
}

export type SitemapResult = { entries: SitemapEntry[]; findings: Finding[] }

function isOwnHttps(url: string, site: SiteConfig): boolean {
  const u = parseUrl(url)
  return (
    !!u &&
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    site.hosts.includes(u.hostname)
  )
}

function validDate(value: string | null | undefined): string | null {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    return null
  }
  return value
}

export function buildSitemap(
  pages: readonly PageNode[],
  site: SiteConfig
): SitemapResult {
  const findings: Finding[] = []
  const entries: SitemapEntry[] = []
  const seen = new Set<string>()
  for (const page of [...pages].sort((a, b) => a.url.localeCompare(b.url))) {
    const subject = { type: "sitemap" as const, id: page.id }
    if (page.status !== 200 || !page.indexable) {
      continue
    }
    if (!isOwnHttps(page.url, site)) {
      findings.push(
        finding(
          "sitemap_url_invalid",
          "error",
          subject,
          "Page URL is not an https URL on the site."
        )
      )
      continue
    }
    const loc = normaliseUrl(page.url)!
    if (page.canonical && normaliseUrl(page.canonical) !== loc) {
      continue // the canonical target carries the entry
    }
    if (seen.has(loc)) {
      findings.push(
        finding(
          "sitemap_duplicate_loc",
          "warning",
          subject,
          "Two pages share one URL."
        )
      )
      continue
    }
    seen.add(loc)
    if (page.updated_at && !validDate(page.updated_at)) {
      findings.push(
        finding(
          "sitemap_lastmod_invalid",
          "info",
          subject,
          "updated_at is not a valid date; lastmod left out."
        )
      )
    }
    const alternates = (page.alternates ?? [])
      .filter((a) => isOwnHttps(a.url, site))
      .map((a) => ({ hreflang: a.locale, href: normaliseUrl(a.url)! }))
      .sort((a, b) => a.hreflang.localeCompare(b.hreflang))
    if (alternates.length !== (page.alternates ?? []).length) {
      findings.push(
        finding(
          "sitemap_alternate_invalid",
          "warning",
          subject,
          "An alternate URL is not an https URL on the site; left out."
        )
      )
    }
    entries.push({ loc, lastmod: validDate(page.updated_at), alternates })
  }
  findings.push(...checkReciprocalAlternates(pages))
  if (entries.length > SITEMAP_MAX_URLS) {
    findings.push(
      finding(
        "sitemap_too_many_urls",
        "error",
        { type: "sitemap", id: "sitemap" },
        "More URLs than one sitemap file may hold.",
        null,
        {
          count: entries.length,
          max: SITEMAP_MAX_URLS,
        }
      )
    )
  }
  return { entries, findings }
}

/** hreflang must be reciprocal: if A names B as an alternate, B must name A. */
export function checkReciprocalAlternates(
  pages: readonly PageNode[]
): Finding[] {
  const byUrl = new Map<string, PageNode>()
  for (const p of pages) {
    const n = normaliseUrl(p.url)
    if (n) {
      byUrl.set(n, p)
    }
  }
  const out: Finding[] = []
  for (const p of pages) {
    const self = normaliseUrl(p.url)
    for (const a of p.alternates ?? []) {
      const target = byUrl.get(normaliseUrl(a.url) ?? "")
      if (!target || target === p) {
        continue
      }
      const back = (target.alternates ?? []).some(
        (b) => normaliseUrl(b.url) === self
      )
      if (!back) {
        out.push(
          finding(
            "hreflang_not_reciprocal",
            "warning",
            { type: "page", id: p.id },
            "Alternate page does not link back.",
            a.locale,
            { target: target.id }
          )
        )
      }
    }
  }
  return out
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

/** Renders a sitemaps.org XML document with xhtml alternates. */
export function renderSitemapXml(entries: readonly SitemapEntry[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
  ]
  for (const e of entries) {
    lines.push("  <url>", `    <loc>${xmlEscape(e.loc)}</loc>`)
    if (e.lastmod) {
      lines.push(`    <lastmod>${xmlEscape(e.lastmod)}</lastmod>`)
    }
    for (const a of e.alternates) {
      lines.push(
        `    <xhtml:link rel="alternate" hreflang="${xmlEscape(a.hreflang)}" href="${xmlEscape(a.href)}"/>`
      )
    }
    lines.push("  </url>")
  }
  lines.push("</urlset>")
  return `${lines.join("\n")}\n`
}
