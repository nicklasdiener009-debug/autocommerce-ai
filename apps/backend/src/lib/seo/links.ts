import { normaliseUrl, parseUrl } from "./canonical"
import { finding, type Finding, type PageNode, type SiteConfig } from "./types"

/**
 * Internal-link and broken-link detection over a supplied page graph
 * (section 8.2). External links are never fetched: only their syntax and
 * scheme are checked.
 */

export const MAX_REDIRECT_HOPS = 1

export type LinkCheckOptions = {
  /** When true, an internal URL missing from the graph is broken; otherwise it is unverified. */
  graph_complete: boolean
}

type Resolved =
  | { kind: "page"; page: PageNode; hops: number }
  | { kind: "loop"; hops: number }
  | { kind: "missing"; hops: number }

function resolve(start: PageNode, byUrl: Map<string, PageNode>): Resolved {
  const seen = new Set<PageNode>([start])
  let page = start
  let hops = 0
  while (page.redirect_to && page.status >= 300 && page.status < 400) {
    const next = byUrl.get(normaliseUrl(page.redirect_to) ?? "")
    hops += 1
    if (!next) {
      return { kind: "missing", hops }
    }
    if (seen.has(next)) {
      return { kind: "loop", hops }
    }
    seen.add(next)
    page = next
  }
  return { kind: "page", page, hops }
}

function resolveHref(href: string, base: URL): URL | null {
  try {
    return new URL(href, base)
  } catch {
    return null
  }
}

export function checkLinks(
  pages: readonly PageNode[],
  site: SiteConfig,
  options: LinkCheckOptions
): Finding[] {
  const byUrl = new Map<string, PageNode>()
  for (const p of pages) {
    const n = normaliseUrl(p.url)
    if (n) {
      byUrl.set(n, p)
    }
  }
  const inbound = new Map<PageNode, number>()
  const out: Finding[] = []

  for (const page of pages) {
    const subject = { type: "page" as const, id: page.id }
    const base = parseUrl(page.url)
    for (const link of page.links) {
      const u = base ? resolveHref(link.href, base) : null
      if (!u || !/^(https?|mailto|tel):$/.test(u.protocol)) {
        out.push(
          finding(
            "link_malformed",
            "warning",
            subject,
            "Link is malformed or uses an unsupported scheme.",
            null,
            { href: link.href.slice(0, 200) }
          )
        )
        continue
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        continue
      }
      const internal = site.hosts.includes(u.hostname)
      if (!internal) {
        continue // external: never fetched
      }
      if (u.protocol === "http:") {
        out.push(
          finding(
            "link_insecure",
            "warning",
            subject,
            "Internal link uses http.",
            null,
            { href: u.toString() }
          )
        )
      }
      const target =
        byUrl.get(normaliseUrl(u.toString())!) ??
        byUrl.get(normaliseUrl(u.toString().replace(/^http:/, "https:"))!)
      if (!target) {
        out.push(
          options.graph_complete
            ? finding(
                "link_broken",
                "error",
                subject,
                "Internal link points to a page that does not exist.",
                null,
                { href: u.toString() }
              )
            : finding(
                "link_target_unverified",
                "info",
                subject,
                "Internal link target is not in the supplied graph.",
                null,
                { href: u.toString() }
              )
        )
        continue
      }
      const r = resolve(target, byUrl)
      if (r.kind === "loop") {
        out.push(
          finding(
            "redirect_loop",
            "error",
            subject,
            "Internal link ends in a redirect loop.",
            null,
            { target: target.id }
          )
        )
        continue
      }
      if (r.kind === "missing") {
        out.push(
          options.graph_complete
            ? finding(
                "link_broken",
                "error",
                subject,
                "Internal link redirects to a page that does not exist.",
                null,
                { target: target.id }
              )
            : finding(
                "link_target_unverified",
                "info",
                subject,
                "Redirect target is not in the supplied graph.",
                null,
                { target: target.id }
              )
        )
        continue
      }
      if (r.hops > 0) {
        out.push(
          finding(
            r.hops > MAX_REDIRECT_HOPS ? "redirect_chain" : "link_to_redirect",
            "warning",
            subject,
            "Internal link goes through a redirect.",
            null,
            {
              target: target.id,
              hops: r.hops,
            }
          )
        )
      }
      const final = r.page
      if (final.status >= 400 || final.status < 200) {
        out.push(
          finding(
            "link_broken",
            "error",
            subject,
            "Internal link points to an error page.",
            null,
            { target: final.id, status: final.status }
          )
        )
        continue
      }
      if (!final.indexable && page.indexable) {
        out.push(
          finding(
            "link_to_noindex",
            "info",
            subject,
            "Indexable page links to a page that is not indexable.",
            null,
            { target: final.id }
          )
        )
      }
      if (final !== page && !link.nofollow) {
        inbound.set(final, (inbound.get(final) ?? 0) + 1)
      }
    }
  }

  for (const page of pages) {
    if (
      page.indexable &&
      page.status === 200 &&
      !page.is_root &&
      !inbound.get(page)
    ) {
      out.push(
        finding(
          "orphan_page",
          "warning",
          { type: "page", id: page.id },
          "No internal link points to this page."
        )
      )
    }
  }
  return out
}
