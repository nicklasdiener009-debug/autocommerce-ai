import { isIP } from "node:net"
import { headers as requestHeaders } from "next/headers"
import { localeTag, type Locale } from "@/i18n/config"

// Thin fetch wrapper for the Medusa Store API. Runs on the server only, so the
// backend URL and the publishable key never reach the browser bundle.

export class BackendUnavailableError extends Error {
  /**
   * `code` from a 5xx `{ code, message }` body, when present: for example
   * `payment_unavailable` from checkout start (F-04). Null on network errors.
   */
  readonly code: string | null

  constructor(cause?: unknown, code: string | null = null) {
    super("backend unavailable")
    this.name = "BackendUnavailableError"
    this.cause = cause
    this.code = code
  }
}

function bodyCode(data: unknown): string | null {
  return data && typeof data === "object" && "code" in data
    ? String((data as { code: unknown }).code)
    : null
}

export interface StoreResponse<T> {
  ok: boolean
  status: number
  data: T | null
  /** `code` from a `{ code, message }` error body, when present. */
  code: string | null
}

/**
 * Reads an environment variable at run time. A dynamic key is not replaced by
 * Next.js at build time (it inlines `process.env.NEXT_PUBLIC_*`), so one image
 * can serve several stores: staging runs a second container of the same image
 * with the second store's key (AG-015-42, F-03).
 */
const runtimeEnv = (name: string): string | undefined => {
  const env: Record<string, string | undefined> = process.env
  return env[name]
}

export function backendConfig() {
  // NEXT_PUBLIC_ names are shared with the E2E workflow. They are read only
  // here, in server code, so neither value is shipped to the browser bundle.
  const baseUrl =
    runtimeEnv("NEXT_PUBLIC_MEDUSA_BACKEND_URL") ?? "http://localhost:9000"
  const publishableKey = runtimeEnv("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY") ?? ""
  return { baseUrl: baseUrl.replace(/\/+$/, ""), publishableKey }
}

/**
 * Proxies in front of this storefront whose X-Forwarded-For is trusted
 * (security review S3-03; staging behind Caddy: 1). Same rule as the
 * backend's TRUSTED_PROXY_HOPS (docs/architecture/checkout-hardening.md 4.3).
 */
export function trustedProxyHops(
  env: Record<string, string | undefined> = process.env
): number {
  const n = Number(env.TRUSTED_PROXY_HOPS ?? 0)
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0
}

/**
 * The customer's IP as our outermost trusted proxy saw it: the `hops`-th
 * entry from the right of X-Forwarded-For. null when not trusted or invalid.
 */
export function forwardedClientIp(
  xff: string | null | undefined,
  hops: number
): string | null {
  if (!hops || !xff) return null
  const chain = xff
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  if (chain.length < hops) return null
  let ip = chain[chain.length - hops]
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(ip)
  if (bracket) ip = bracket[1]
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip))
    ip = ip.slice(0, ip.lastIndexOf(":"))
  return isIP(ip) ? ip.toLowerCase() : null
}

/**
 * Backend routes with per-IP rate limits: they get the customer's IP. Carts
 * too (AG-015-38: cart create, write and promotion limits), else every
 * shopper would share the storefront's own IP.
 */
const FORWARD_CLIENT_IP = /^\/store\/(ac\/|carts(?:[/?]|$))/

async function clientIpForBackend(): Promise<string | null> {
  const hops = trustedProxyHops()
  if (!hops) return null
  try {
    return forwardedClientIp(
      (await requestHeaders()).get("x-forwarded-for"),
      hops
    )
  } catch {
    // Outside a request (build, tests): nothing to forward.
    return null
  }
}

export async function storeFetch<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "DELETE"
    body?: unknown
    locale?: Locale
    headers?: Record<string, string>
  } = {}
): Promise<StoreResponse<T>> {
  const { baseUrl, publishableKey } = backendConfig()
  const headers: Record<string, string> = {
    accept: "application/json",
    "x-publishable-api-key": publishableKey,
    ...options.headers,
  }
  if (options.locale) headers["x-medusa-locale"] = localeTag[options.locale]
  // S3-03: never pass on a client-supplied value. For rate-limited routes,
  // send exactly one entry, the customer's IP; the backend trusts one hop.
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "x-forwarded-for") delete headers[name]
  }
  if (FORWARD_CLIENT_IP.test(path)) {
    const ip = await clientIpForBackend()
    if (ip) headers["x-forwarded-for"] = ip
  }
  if (options.body !== undefined) headers["content-type"] = "application/json"

  let response: Response
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    throw new BackendUnavailableError(error)
  }
  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (response.status >= 500) {
    throw new BackendUnavailableError(response.status, bodyCode(data))
  }
  const code = response.ok ? null : bodyCode(data)
  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? (data as T) : null,
    code,
  }
}
