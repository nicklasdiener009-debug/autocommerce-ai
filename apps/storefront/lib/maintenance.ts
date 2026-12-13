/**
 * Maintenance mode (B133-07a). With MAINTENANCE_MODE=1 every page answers a
 * static nl/de 503 with Retry-After. Excluded: health probes and static assets.
 * Admin bypass: MAINTENANCE_BYPASS_IPS (comma list); the client IP is the LAST
 * X-Forwarded-For entry, which the trusted proxy (Caddy) appends.
 */
const RETRY_AFTER_SECONDS = "600"

const TEXT = {
  nl: {
    title: "Onderhoud",
    body: "De winkel is tijdelijk in onderhoud. Probeer het over een paar minuten opnieuw.",
  },
  de: {
    title: "Wartungsarbeiten",
    body: "Der Shop wird gerade gewartet. Bitte versuchen Sie es in einigen Minuten erneut.",
  },
} as const

export function maintenanceOn(
  env: Record<string, string | undefined>
): boolean {
  return env.MAINTENANCE_MODE === "1"
}

export function isExcludedPath(pathname: string): boolean {
  return (
    pathname === "/health" ||
    pathname === "/healthz" ||
    pathname === "/api/health" ||
    pathname.startsWith("/_next/")
  )
}

export function isBypassed(
  xForwardedFor: string | null,
  env: Record<string, string | undefined>
): boolean {
  const allow = (env.MAINTENANCE_BYPASS_IPS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  if (allow.length === 0 || !xForwardedFor) return false
  const ip = xForwardedFor.split(",").pop()?.trim() ?? ""
  return allow.includes(ip)
}

function localeOf(pathname: string): "nl" | "de" {
  return pathname.split("/")[1] === "de" ? "de" : "nl"
}

/** The maintenance response, or null when the request should pass. */
export function maintenanceResponse(
  pathname: string,
  xForwardedFor: string | null,
  env: Record<string, string | undefined>
): Response | null {
  if (!maintenanceOn(env) || isExcludedPath(pathname)) return null
  if (isBypassed(xForwardedFor, env)) return null
  const t = TEXT[localeOf(pathname)]
  const html = `<!doctype html><html lang="${localeOf(pathname)}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${t.title}</title></head><body><main><h1>${t.title}</h1><p>${t.body}</p></main></body></html>`
  return new Response(html, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "retry-after": RETRY_AFTER_SECONDS,
      "cache-control": "no-store",
    },
  })
}
