import { MedusaError } from "@medusajs/framework/utils"
import { finding, type Finding, type PageNode, type SiteConfig } from "./types"

/**
 * Canonical URL rules (section 8.2). A canonical must be an absolute `https:`
 * URL on one of the site's own hosts, without credentials, port, query or
 * fragment, and point at an indexable page of the supplied graph that is its
 * own canonical (no chains).
 */

export function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** Normalised form used to compare URLs: lower-case host, no fragment, no default port. */
export function normaliseUrl(value: string): string | null {
  const u = parseUrl(value)
  if (!u) {
    return null
  }
  u.hash = ""
  return u.toString()
}

/** Builds the canonical URL of a path on the site base (`https://host`). */
export function canonicalUrl(base: string, path: string): string {
  const b = parseUrl(base)
  if (!b || b.protocol !== "https:" || b.username || b.password || b.port) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_site_base")
  }
  const clean = `/${path.split(/[?#]/)[0].replace(/^\/+/, "")}`.replace(
    /\/{2,}/g,
    "/"
  )
  return new URL(clean, b.origin).toString()
}

export function checkCanonicalUrl(
  page: Pick<PageNode, "id" | "canonical">,
  site: SiteConfig
): Finding[] {
  const subject = { type: "page" as const, id: page.id }
  const raw = page.canonical?.trim()
  if (!raw) {
    return [
      finding(
        "canonical_missing",
        "warning",
        subject,
        "Page has no canonical URL."
      ),
    ]
  }
  const u = parseUrl(raw)
  if (!u) {
    return [
      finding(
        "canonical_not_absolute",
        "error",
        subject,
        "Canonical is not an absolute URL."
      ),
    ]
  }
  const out: Finding[] = []
  if (u.protocol !== "https:") {
    out.push(
      finding(
        "canonical_not_https",
        "error",
        subject,
        "Canonical does not use https."
      )
    )
  }
  if (u.username || u.password) {
    out.push(
      finding(
        "canonical_has_credentials",
        "error",
        subject,
        "Canonical contains credentials."
      )
    )
  }
  if (u.port) {
    out.push(
      finding("canonical_has_port", "error", subject, "Canonical names a port.")
    )
  }
  if (u.search) {
    out.push(
      finding(
        "canonical_has_query",
        "warning",
        subject,
        "Canonical has a query string."
      )
    )
  }
  if (u.hash) {
    out.push(
      finding(
        "canonical_has_fragment",
        "warning",
        subject,
        "Canonical has a fragment."
      )
    )
  }
  if (!site.hosts.includes(u.hostname)) {
    out.push(
      finding(
        "canonical_foreign_host",
        "error",
        subject,
        "Canonical points to another site.",
        null,
        { host: u.hostname }
      )
    )
  }
  return out
}

/** Canonical checks that need the page graph: the target must exist, be indexable and be its own canonical. */
export function checkCanonicals(
  pages: readonly PageNode[],
  site: SiteConfig
): Finding[] {
  const byUrl = new Map<string, PageNode>()
  for (const p of pages) {
    const n = normaliseUrl(p.url)
    if (n) {
      byUrl.set(n, p)
    }
  }
  const out: Finding[] = []
  for (const page of pages) {
    const own = checkCanonicalUrl(page, site)
    out.push(...own)
    if (own.some((f) => f.severity === "error") || !page.canonical?.trim()) {
      continue
    }
    const subject = { type: "page" as const, id: page.id }
    const target = byUrl.get(normaliseUrl(page.canonical)!)
    if (!target) {
      out.push(
        finding(
          "canonical_target_unknown",
          "warning",
          subject,
          "Canonical target is not in the page graph."
        )
      )
      continue
    }
    if (target.status !== 200 || !target.indexable) {
      out.push(
        finding(
          "canonical_target_not_indexable",
          "error",
          subject,
          "Canonical points to a page that is not indexable.",
          null,
          {
            target: target.id,
            status: target.status,
          }
        )
      )
      continue
    }
    if (
      target !== page &&
      target.canonical &&
      normaliseUrl(target.canonical) !== normaliseUrl(target.url)
    ) {
      out.push(
        finding(
          "canonical_chain",
          "warning",
          subject,
          "Canonical target has a canonical of its own.",
          null,
          { target: target.id }
        )
      )
    }
    if (page.indexable && target !== page) {
      out.push(
        finding(
          "canonical_indexable_duplicate",
          "info",
          subject,
          "Indexable page names another page as canonical.",
          null,
          { target: target.id }
        )
      )
    }
  }
  return out
}
