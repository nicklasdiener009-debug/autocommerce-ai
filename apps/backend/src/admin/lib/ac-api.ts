/**
 * AG-015-01 control centre: the only way the admin extension talks to the
 * backend. It calls existing `/admin/ac/**` routes with the signed-in admin
 * session cookie and never decides anything itself: every decision, limit
 * and governance check stays in the backend routes (contract 1.2, 2.1).
 */

export type HttpMethod = "GET" | "POST"

export type Query = Record<string, string | number | boolean | null | undefined>

/** One request exactly as it will be sent; confirmation dialogs show this object. */
export type AcRequest = {
  method: HttpMethod
  path: string
  query?: Query
  body?: Record<string, unknown>
  headers?: Record<string, string>
}

export type AcOk<T> = { ok: true; status: number; data: T }
export type AcFail = {
  ok: false
  /** 0 = the request never reached the backend (network error). */
  status: number
  code: string
  message: string
  /** The backend's JSON error body (reasons, readiness...), when it sent one. */
  body?: Record<string, unknown>
}
export type AcResult<T> = AcOk<T> | AcFail

export type FetchLike = (
  input: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
    credentials: "include"
  }
) => Promise<{
  status: number
  ok: boolean
  headers: { get(name: string): string | null }
  text(): Promise<string>
}>

/** Thrown by query functions so the query library sees a failure. */
export class AcRequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(fail: AcFail) {
    super(fail.message)
    this.name = "AcRequestError"
    this.status = fail.status
    this.code = fail.code
  }
}

const PATH = /^\/admin\/ac\/[A-Za-z0-9_\-./]+$|^\/admin\/sales-channels$/

/**
 * Only our own admin routes (and the sales channel list for the store
 * picker). A path with `..` or a full URL is refused, so a value from a
 * response can never send the session cookie elsewhere.
 */
export function assertAdminPath(path: string): string {
  if (!PATH.test(path) || path.includes("..") || path.includes("//")) {
    throw new Error(`refused path: ${path.slice(0, 80)}`)
  }
  return path
}

/** Path segment from an id the backend gave us; same alphabet as ROUTE_ID. */
export function seg(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new Error("invalid id")
  }
  return id
}

export function buildUrl(base: string, path: string, query?: Query): string {
  assertAdminPath(path)
  const root = base.endsWith("/") ? base.slice(0, -1) : base
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === "") continue
    params.append(k, String(v))
  }
  const qs = params.toString()
  return `${root}${path}${qs ? `?${qs}` : ""}`
}

declare const __BACKEND_URL__: string | undefined

/** Backend URL the admin bundler injects; same origin when it is absent. */
export function backendUrl(): string {
  try {
    return typeof __BACKEND_URL__ === "string" ? __BACKEND_URL__ : ""
  } catch {
    return ""
  }
}

function parseJson(text: string): unknown {
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Sends one request and maps the answer to a result. Never throws for HTTP
 * or network failures; the `{code, message}` error shape (contract 2.1) is
 * kept as the backend sent it.
 */
export async function acRequest<T>(
  req: AcRequest,
  opts: { fetch?: FetchLike; base?: string } = {}
): Promise<AcResult<T>> {
  const doFetch =
    opts.fetch ?? ((globalThis as { fetch?: unknown }).fetch as FetchLike)
  let url: string
  try {
    url = buildUrl(opts.base ?? backendUrl(), req.path, req.query)
  } catch (e) {
    return {
      ok: false,
      status: 0,
      code: "invalid_path",
      message: String((e as Error).message),
    }
  }
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(req.headers ?? {}),
  }
  let body: string | undefined
  if (req.method === "POST") {
    headers["content-type"] = "application/json"
    body = JSON.stringify(req.body ?? {})
  }
  let res: Awaited<ReturnType<FetchLike>>
  try {
    res = await doFetch(url, {
      method: req.method,
      headers,
      body,
      credentials: "include",
    })
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message: "the backend could not be reached",
    }
  }
  const text = await res.text()
  const type = res.headers.get("content-type") ?? ""
  if (res.ok) {
    if (type.includes("application/json")) {
      return { ok: true, status: res.status, data: parseJson(text) as T }
    }
    return { ok: true, status: res.status, data: text as unknown as T }
  }
  const parsed = type.includes("application/json") ? parseJson(text) : undefined
  const err = (parsed ?? {}) as {
    code?: unknown
    type?: unknown
    message?: unknown
  }
  const code =
    typeof err.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(err.code)
      ? err.code
      : typeof err.type === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(err.type)
        ? err.type
        : `http_${res.status}`
  const message =
    typeof err.message === "string" ? err.message.slice(0, 300) : ""
  const failBody =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  return {
    ok: false,
    status: res.status,
    code,
    message,
    ...(failBody ? { body: failBody } : {}),
  }
}

/** For query functions: data or an AcRequestError. */
export async function acRequestOrThrow<T>(
  req: AcRequest,
  opts: { fetch?: FetchLike; base?: string } = {}
): Promise<T> {
  const r = await acRequest<T>(req, opts)
  if (!r.ok) throw new AcRequestError(r)
  return r.data
}
