import { localeTag, type Locale } from "@/i18n/config"

// Thin fetch wrapper for the Medusa Store API. Runs on the server only, so the
// backend URL and the publishable key never reach the browser bundle.

export class BackendUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("backend unavailable")
    this.name = "BackendUnavailableError"
    this.cause = cause
  }
}

export interface StoreResponse<T> {
  ok: boolean
  status: number
  data: T | null
  /** `code` from a `{ code, message }` error body, when present. */
  code: string | null
}

export function backendConfig() {
  // NEXT_PUBLIC_ names are shared with the E2E workflow. They are read only
  // here, in server code, so neither value is shipped to the browser bundle.
  const baseUrl =
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ?? "http://localhost:9000"
  const publishableKey = process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? ""
  return { baseUrl: baseUrl.replace(/\/+$/, ""), publishableKey }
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
  if (response.status >= 500) throw new BackendUnavailableError(response.status)

  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  const code =
    !response.ok && data && typeof data === "object" && "code" in data
      ? String((data as { code: unknown }).code)
      : null
  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? (data as T) : null,
    code,
  }
}
