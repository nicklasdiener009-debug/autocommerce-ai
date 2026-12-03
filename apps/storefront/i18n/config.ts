// Markets and locales (first-shopping-journey.md section 2 and 8).
// Locale and market are 1:1 in this slice.

export const locales = ["nl", "de"] as const
export type Locale = (typeof locales)[number]

export const defaultLocale: Locale = "nl"

/** BCP 47 tag for Intl formatting and the Medusa `x-medusa-locale` header. */
export const localeTag: Record<Locale, string> = {
  nl: "nl-NL",
  de: "de-DE",
}

/** ISO 3166-1 alpha-2 country of the Medusa region for each market. */
export const marketCountry: Record<Locale, string> = {
  nl: "nl",
  de: "de",
}

export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === "string" && (locales as readonly string[]).includes(value)
  )
}

/**
 * Pick a pre-selection for the market chooser from an Accept-Language header.
 * Never used to redirect (contract section 8: no IP or header redirect).
 */
export function localeFromAcceptLanguage(
  header: string | null | undefined
): Locale | null {
  if (!header) return null
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";")
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="))
      const quality = q ? Number.parseFloat(q.slice(2)) : 1
      return {
        lang: tag.trim().toLowerCase().split("-")[0],
        quality: Number.isFinite(quality) ? quality : 0,
        index,
      }
    })
    .filter((entry) => entry.lang && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
  const match = ranked.find((entry) => isLocale(entry.lang))
  return match ? (match.lang as Locale) : null
}

/**
 * Rewrite an in-app path to another locale, keeping the rest of the path and
 * the query string and fragment. Returns null for anything that is not a local store path,
 * so a switcher can never become an open redirect.
 */
export function switchLocalePath(path: string, to: Locale): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return null
  }
  if (path.includes("\r") || path.includes("\n")) return null
  const separator = path.search(/[?#]/)
  const pathname = separator < 0 ? path : path.slice(0, separator)
  const suffix = path.slice(pathname.length)
  const segments = pathname.split("/")
  // segments[0] is "" because the path starts with "/"
  if (isLocale(segments[1])) {
    segments[1] = to
    return segments.join("/") + suffix
  }
  if (pathname === "/") return `/${to}${suffix}`
  return null
}
