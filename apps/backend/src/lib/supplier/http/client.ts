import http from "node:http"
import https from "node:https"
import { lookup as dnsLookup } from "node:dns/promises"
import { isIP, type LookupFunction } from "node:net"
import {
  ConnectorError,
  type HttpRequest,
  type HttpResponse,
  type RateLimitConfig,
  type SafeLogger,
} from "../contract"
import { isBlockedAddress } from "./ip"
import {
  defaultSleep,
  limiterFor,
  type SupplierRateLimiter,
  type Sleep,
} from "./rate-limit"

/**
 * The only outbound HTTP of the supplier pipeline (supplier-pipeline.md
 * section 5.1). Node built-ins only. Guarantees:
 * - https only, port 443, host in SUPPLIER_API_HOSTS / SUPPLIER_FEED_HOSTS;
 * - every resolved address checked against private/reserved ranges, and the
 *   connection pinned to the checked address (no DNS rebinding window);
 * - redirects only to the same scheme, host and port, at most 3;
 * - connect timeout, and one total timeout per attempt covering DNS and the
 *   whole redirect chain (B137-01); streamed size cap, no compression;
 * - retries with full-jitter backoff for timeout/unavailable/rate_limited,
 *   honouring Retry-After up to 300 s; per-supplier token bucket;
 * - logs carry codes, host, status and counts only: never paths, queries,
 *   headers or bodies, and errors never include them either.
 * - a third allow-list, `image` (CATALOGUE_IMAGE_HOSTS), for the catalogue
 *   image checks: the body comes back as a latin1 "byte string" (one char per
 *   byte, never UTF-8 decoded), the size cap is 5 MiB, at most one retry and
 *   no redirect is followed.
 * Test-only exception: http://127.0.0.1:<port> when NODE_ENV=test and
 * SUPPLIER_TEST_ALLOW_LOCALHOST=1.
 */

export const LIMITS = {
  connectTimeoutMs: 5_000,
  totalTimeoutMs: 30_000,
  maxTimeoutMs: 120_000,
  apiMaxBytes: 10 * 1024 * 1024,
  feedMaxBytes: 5 * 1024 * 1024,
  maxRedirects: 3,
  maxRetries: 3,
  imageMaxBytes: 5 * 1024 * 1024,
  imageMaxRetries: 1,
  backoffBaseMs: 1_000,
  backoffCapMs: 30_000,
  maxRetryAfterS: 300,
  /** An image host must not be able to stall a validation run. */
  imageMaxRetryAfterS: 5,
} as const

/** `image`: CATALOGUE_IMAGE_HOSTS, used by the validation image checks. */
export type AllowList = "api" | "feed" | "image"

export type ResolvedAddress = { address: string; family: number }
export type Resolver = (host: string) => Promise<ResolvedAddress[]>
type RequestFn = (
  options: https.RequestOptions,
  cb: (res: http.IncomingMessage) => void
) => http.ClientRequest

export type SafeHttpClientOptions = {
  supplierId: string
  rateLimit: RateLimitConfig
  env?: Record<string, string | undefined>
  logger?: SafeLogger
  signal?: AbortSignal
  /** Test seams: DNS, transport, clock, randomness, sleeping, limiter. */
  resolve?: Resolver
  transport?: { https: RequestFn; http: RequestFn }
  sleep?: Sleep
  random?: () => number
  limiter?: SupplierRateLimiter
  connectTimeoutMs?: number
  /** Per-supplier host scope; when set, a request must match it as well as the env allow-list. */
  supplierHosts?: { api: readonly string[]; feed: readonly string[] }
}

const defaultResolve: Resolver = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family,
  }))

const noopLogger: SafeLogger = { info() {}, warn() {} }

/** Comma-separated host list from an env var: lower case, plain host names or IPs only. */
export function parseHostList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]{1,253}$/.test(h) || isIP(h) === 6)
}

function testLocalhostAllowed(
  env: Record<string, string | undefined>
): boolean {
  return env.NODE_ENV === "test" && env.SUPPLIER_TEST_ALLOW_LOCALHOST === "1"
}

const ALLOW_LIST_VARS: Record<AllowList, string> = {
  api: "SUPPLIER_API_HOSTS",
  feed: "SUPPLIER_FEED_HOSTS",
  image: "CATALOGUE_IMAGE_HOSTS",
}

type Target = { url: URL; local: boolean }

/** Checks scheme, credentials, port and the allow-list. Never echoes the URL. */
export function checkTarget(
  raw: string,
  allowList: AllowList,
  env: Record<string, string | undefined>,
  /** The supplier's own hosts (from its config); a target must match these too. */
  supplierHosts?: readonly string[]
): Target {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ConnectorError(
      "config_invalid",
      "request URL is not a valid absolute URL"
    )
  }
  if (url.username || url.password) {
    throw new ConnectorError(
      "config_invalid",
      "request URL must not contain credentials"
    )
  }
  if (
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.port &&
    testLocalhostAllowed(env)
  ) {
    if (supplierHosts && !supplierHosts.includes(url.host)) {
      throw new ConnectorError(
        "host_not_allowed",
        "host is not this supplier's configured host"
      )
    }
    return { url, local: true }
  }
  if (url.protocol !== "https:") {
    throw new ConnectorError("host_not_allowed", "only https is allowed")
  }
  if (url.port && url.port !== "443") {
    throw new ConnectorError(
      "host_not_allowed",
      "only the default https port is allowed"
    )
  }
  const listVar = ALLOW_LIST_VARS[allowList]
  const hosts = parseHostList(env[listVar])
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (!hosts.includes(host)) {
    throw new ConnectorError(
      "host_not_allowed",
      `host ${host.slice(0, 100)} is not in ${listVar}`
    )
  }
  // Scoped per supplier (security review L1): the global allow-list AND the
  // host the supplier's own config names.
  if (supplierHosts && !supplierHosts.includes(host)) {
    throw new ConnectorError(
      "host_not_allowed",
      `host ${host.slice(0, 100)} is not this supplier's configured host`
    )
  }
  return { url, local: false }
}

/** Hosts a supplier's config names: its https feed host and its REST base URL host. */
export function supplierHostsOf(
  supplier: {
    feed: { kind: string; url?: string }
    mapping: { rest?: { base_url: string } }
  },
  allowList: "api" | "feed"
): string[] {
  const raw =
    allowList === "api"
      ? supplier.mapping.rest?.base_url
      : supplier.feed.kind === "https"
        ? supplier.feed.url
        : undefined
  if (!raw) return []
  try {
    const u = new URL(raw)
    // 127.0.0.1 test URLs are compared with their port (url.host), real hosts by name.
    return [
      u.protocol === "http:"
        ? u.host
        : u.hostname.toLowerCase().replace(/^\[|\]$/g, ""),
    ]
  } catch {
    return []
  }
}

/** Resolves and checks every address; returns the one to pin. */
export async function resolvePinned(
  host: string,
  resolve: Resolver
): Promise<ResolvedAddress> {
  const literal = isIP(host)
  let addresses: ResolvedAddress[]
  if (literal) {
    addresses = [{ address: host, family: literal }]
  } else {
    try {
      addresses = await resolve(host)
    } catch {
      throw new ConnectorError("unavailable", "host name could not be resolved")
    }
  }
  if (!addresses.length)
    throw new ConnectorError("unavailable", "host name has no addresses")
  // All must be public: a mixed answer is a classic rebinding setup.
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new ConnectorError(
      "host_not_allowed",
      "host resolves to a private or reserved address"
    )
  }
  return addresses[0]
}

/** Rejects with `timeout` after `ms`, or `unavailable` on abort; the inner promise is left to settle. */
export function withDeadline<T>(
  p: Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new ConnectorError("unavailable", "request aborted"))
  }
  return new Promise<T>((resolveP, rejectP) => {
    const onAbort = () =>
      done(() => rejectP(new ConnectorError("unavailable", "request aborted")))
    const timer = setTimeout(
      () =>
        done(() =>
          rejectP(
            new ConnectorError("timeout", "host name resolution timed out")
          )
        ),
      Math.max(1, ms)
    )
    let settled = false
    function done(fn: () => void) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      fn()
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    p.then(
      (v) => done(() => resolveP(v)),
      (e) => done(() => rejectP(e))
    )
  })
}

/** A lookup that always answers with the pinned (already checked) address. */
export function pinnedLookup(pinned: ResolvedAddress): LookupFunction {
  return ((
    _host: string,
    options: unknown,
    cb: (...args: unknown[]) => void
  ) => {
    const callback = typeof options === "function" ? (options as typeof cb) : cb
    const all =
      typeof options === "object" &&
      options !== null &&
      (options as { all?: boolean }).all
    if (all)
      callback(null, [{ address: pinned.address, family: pinned.family }])
    else callback(null, pinned.address, pinned.family)
  }) as unknown as LookupFunction
}

/** Retry-After as seconds (delta or HTTP date); undefined when absent or unreadable. */
export function parseRetryAfter(
  value: string | undefined,
  nowMs: number
): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  if (/^\d{1,9}$/.test(v)) return Number(v)
  const t = Date.parse(v)
  if (Number.isNaN(t)) return undefined
  return Math.max(0, Math.ceil((t - nowMs) / 1000))
}

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept-encoding",
  "cookie",
  "proxy-authorization",
])

function buildHeaders(
  extra: Record<string, string> | undefined,
  allowList: AllowList = "api"
): Record<string, string> {
  const headers: Record<string, string> = {
    "user-agent": "autocommerce-supplier-sync/1",
    accept:
      allowList === "image"
        ? "image/jpeg, image/png, image/webp, image/avif"
        : "application/json, text/csv;q=0.9, */*;q=0.1",
    "accept-encoding": "identity",
  }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (!HEADER_NAME.test(k) || RESERVED_HEADERS.has(k.toLowerCase())) {
      throw new ConnectorError(
        "config_invalid",
        "request header is not allowed"
      )
    }
    if (typeof v !== "string" || /[\r\n\u0000]/.test(v)) {
      throw new ConnectorError(
        "config_invalid",
        "request header value is invalid"
      )
    }
    headers[k.toLowerCase()] = v
  }
  return headers
}

function headerValue(h: http.IncomingHttpHeaders[string]): string | undefined {
  return Array.isArray(h) ? h[0] : h
}

/** Response headers safe to hand to connectors (no cookies). */
function safeHeaders(h: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h)) {
    if (k === "set-cookie" || v === undefined) continue
    out[k] = Array.isArray(v) ? v.join(", ") : v
  }
  return out
}

function networkError(e: unknown): ConnectorError {
  if (e instanceof ConnectorError) return e
  return new ConnectorError("unavailable", "connection failed")
}

type Single =
  | { kind: "response"; res: HttpResponse }
  | { kind: "redirect"; location: string }

/**
 * Images are never fetched through a redirect: the storefront's image
 * optimizer does not follow them either. The Location header only decides
 * the code: a target that is invalid, off the allow-list, on another scheme
 * or port, carries credentials or is a private address literal is
 * `redirect_blocked` (unsafe); any other redirect is `invalid_response`.
 */
function imageRedirectError(
  location: string,
  from: Target,
  env: Record<string, string | undefined>
): ConnectorError {
  const blocked = new ConnectorError(
    "redirect_blocked",
    "redirect to a disallowed target"
  )
  try {
    const next = new URL(location, from.url)
    const t = checkTarget(next.toString(), "image", env)
    const literal = t.url.hostname.replace(/^\[|\]$/g, "")
    if (!t.local && isIP(literal) && isBlockedAddress(literal)) return blocked
  } catch {
    return blocked
  }
  return new ConnectorError(
    "invalid_response",
    "image redirects are not followed"
  )
}

/** The same client, also accepting the `image` allow-list. */
export type ImageCapableHttpClient = {
  get(req: HttpRequest, allowList: AllowList): Promise<HttpResponse>
}

export function createSafeHttpClient(
  opts: SafeHttpClientOptions
): ImageCapableHttpClient {
  const env = opts.env ?? process.env
  const logger = opts.logger ?? noopLogger
  const resolve = opts.resolve ?? defaultResolve
  const transport = opts.transport ?? {
    https: https.request,
    http: http.request,
  }
  const sleep = opts.sleep ?? defaultSleep
  const random = opts.random ?? Math.random
  const limiter = opts.limiter ?? limiterFor(opts.supplierId, opts.rateLimit)
  const connectTimeoutMs = Math.min(
    opts.connectTimeoutMs ?? LIMITS.connectTimeoutMs,
    LIMITS.connectTimeoutMs
  )

  function once(
    target: Target,
    headers: Record<string, string>,
    totalMs: number,
    maxBytes: number,
    binary: boolean
  ): Promise<Single> {
    return (async () => {
      const { url, local } = target
      const host = url.hostname.replace(/^\[|\]$/g, "")
      const startedAt = Date.now()
      // B137-01: name resolution counts against the time budget and honours
      // abort; a resolver that never answers must not hang the sync run.
      const pinned = local
        ? { address: "127.0.0.1", family: 4 }
        : await withDeadline(resolvePinned(host, resolve), totalMs, opts.signal)
      const remainingMs = Math.max(1, totalMs - (Date.now() - startedAt))

      return new Promise<Single>((resolveP, rejectP) => {
        let settled = false
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(totalTimer)
          clearTimeout(connectTimer)
          opts.signal?.removeEventListener("abort", onAbort)
          fn()
        }
        const fail = (err: ConnectorError) => {
          finish(() => rejectP(err))
          req.destroy()
        }
        const onAbort = () =>
          fail(new ConnectorError("unavailable", "request aborted"))

        const request = local ? transport.http : transport.https
        const req = request(
          {
            protocol: url.protocol,
            host,
            servername: local || isIP(host) ? undefined : host,
            port: url.port ? Number(url.port) : local ? 80 : 443,
            path: url.pathname + url.search,
            method: "GET",
            headers,
            lookup: pinnedLookup(pinned),
            agent: false,
          },
          (res) => {
            clearTimeout(connectTimer)
            const status = res.statusCode ?? 0
            if (status >= 300 && status < 400) {
              const location = headerValue(res.headers.location)
              res.destroy()
              if (!location)
                return fail(
                  new ConnectorError(
                    "invalid_response",
                    "redirect without location",
                    { status }
                  )
                )
              return finish(() => resolveP({ kind: "redirect", location }))
            }
            if (status === 401 || status === 403) {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "auth_failed",
                  `supplier rejected the credentials (${status})`,
                  { status }
                )
              )
            }
            if (status === 429) {
              res.destroy()
              const retryAfter = parseRetryAfter(
                headerValue(res.headers["retry-after"]),
                Date.now()
              )
              return fail(
                new ConnectorError(
                  "rate_limited",
                  "supplier rate limit reached",
                  { status, retry_after_s: retryAfter }
                )
              )
            }
            if (status === 408) {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "timeout",
                  "supplier reported a request timeout",
                  { status }
                )
              )
            }
            if (status >= 500) {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "unavailable",
                  `supplier server error (${status})`,
                  { status }
                )
              )
            }
            if (status < 200 || status >= 300) {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "invalid_response",
                  `unexpected status ${status}`,
                  { status }
                )
              )
            }
            const encoding = (
              headerValue(res.headers["content-encoding"]) ?? "identity"
            ).toLowerCase()
            if (encoding !== "identity") {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "invalid_response",
                  "compressed responses are not accepted",
                  { status }
                )
              )
            }
            const declared = Number(
              headerValue(res.headers["content-length"]) ?? NaN
            )
            if (Number.isFinite(declared) && declared > maxBytes) {
              // fail() destroys the request and with it the response.
              return fail(
                new ConnectorError(
                  "too_large",
                  `response exceeds ${maxBytes} bytes`,
                  { status }
                )
              )
            }
            const chunks: Buffer[] = []
            let size = 0
            res.on("data", (chunk: Buffer) => {
              size += chunk.length
              if (size > maxBytes) {
                fail(
                  new ConnectorError(
                    "too_large",
                    `response exceeds ${maxBytes} bytes`,
                    { status }
                  )
                )
                return res.destroy()
              }
              chunks.push(chunk)
            })
            res.on("error", () =>
              fail(
                new ConnectorError("unavailable", "response stream failed", {
                  status,
                })
              )
            )
            res.on("aborted", () =>
              fail(
                new ConnectorError("unavailable", "response was cut off", {
                  status,
                })
              )
            )
            res.on("end", () => {
              if (settled) return
              let body: string
              try {
                body = binary
                  ? Buffer.concat(chunks).toString("latin1")
                  : new TextDecoder("utf-8", { fatal: true }).decode(
                      Buffer.concat(chunks)
                    )
              } catch {
                return fail(
                  new ConnectorError(
                    "invalid_response",
                    "response is not valid UTF-8",
                    { status }
                  )
                )
              }
              if (!binary && body.charCodeAt(0) === 0xfeff) body = body.slice(1)
              logger.info("supplier_http_response", {
                host: host.slice(0, 100),
                status,
                bytes: size,
              })
              finish(() =>
                resolveP({
                  kind: "response",
                  res: {
                    status,
                    headers: safeHeaders(res.headers),
                    body,
                    url: url.toString(),
                  },
                })
              )
            })
          }
        )
        const connectTimer = setTimeout(
          () => fail(new ConnectorError("timeout", "connection timed out")),
          connectTimeoutMs
        )
        req.on("socket", (socket) => {
          socket.once(local ? "connect" : "secureConnect", () =>
            clearTimeout(connectTimer)
          )
        })
        const totalTimer = setTimeout(
          () => fail(new ConnectorError("timeout", "request timed out")),
          remainingMs
        )
        req.on("error", (e) => fail(networkError(e)))
        if (opts.signal?.aborted) return onAbort()
        opts.signal?.addEventListener("abort", onAbort, { once: true })
        req.end()
      })
    })()
  }

  /** The per-supplier host scope applies to supplier lists only. */
  function supplierScope(allowList: AllowList): readonly string[] | undefined {
    return allowList === "image" ? undefined : opts.supplierHosts?.[allowList]
  }

  /** One logical request: follows allowed redirects. */
  async function followRedirects(
    req: HttpRequest,
    allowList: AllowList,
    headers: Record<string, string>,
    totalMs: number,
    maxBytes: number
  ): Promise<HttpResponse> {
    let target = checkTarget(req.url, allowList, env, supplierScope(allowList))
    // B137-01: one time budget for the whole redirect chain, not per hop.
    const deadline = Date.now() + totalMs
    for (let hop = 0; ; hop++) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new ConnectorError("timeout", "request timed out")
      }
      const r = await once(
        target,
        headers,
        remaining,
        maxBytes,
        allowList === "image"
      )
      if (r.kind === "response") return r.res
      if (allowList === "image")
        throw imageRedirectError(r.location, target, env)
      if (hop >= LIMITS.maxRedirects) {
        throw new ConnectorError("redirect_blocked", "too many redirects")
      }
      let next: URL
      try {
        next = new URL(r.location, target.url)
      } catch {
        throw new ConnectorError(
          "redirect_blocked",
          "redirect location is invalid"
        )
      }
      if (
        next.protocol !== target.url.protocol ||
        next.host !== target.url.host
      ) {
        throw new ConnectorError(
          "redirect_blocked",
          "redirect to another host or scheme is not followed"
        )
      }
      if (next.username || next.password) {
        throw new ConnectorError(
          "redirect_blocked",
          "redirect location contains credentials"
        )
      }
      target = { url: next, local: target.local }
    }
  }

  return {
    async get(req: HttpRequest, allowList: AllowList): Promise<HttpResponse> {
      if (req.method && req.method !== "GET") {
        throw new ConnectorError("config_invalid", "only GET is supported")
      }
      const headers = buildHeaders(req.headers, allowList)
      const totalMs = Math.max(
        1,
        Math.min(req.timeout_ms ?? LIMITS.totalTimeoutMs, LIMITS.maxTimeoutMs)
      )
      const cap =
        allowList === "feed"
          ? LIMITS.feedMaxBytes
          : allowList === "image"
            ? LIMITS.imageMaxBytes
            : LIMITS.apiMaxBytes
      const maxRetries =
        allowList === "image" ? LIMITS.imageMaxRetries : LIMITS.maxRetries
      const maxRetryAfterS =
        allowList === "image"
          ? LIMITS.imageMaxRetryAfterS
          : LIMITS.maxRetryAfterS
      const maxBytes = Math.max(1, Math.min(req.max_bytes ?? cap, cap))
      // Validate before taking a token, so a config error never waits.
      const first = checkTarget(
        req.url,
        allowList,
        env,
        supplierScope(allowList)
      )
      const host = first.url.hostname.slice(0, 100)

      for (let attempt = 0; ; attempt++) {
        const release = await limiter.acquire(opts.signal)
        try {
          return await followRedirects(
            req,
            allowList,
            headers,
            totalMs,
            maxBytes
          )
        } catch (e) {
          const err = networkError(e)
          if (
            err.code === "host_not_allowed" ||
            err.code === "redirect_blocked"
          ) {
            // Alert signal (game-day 10): a private, reserved or unsafe
            // target was refused. Host and reason code only.
            logger.warn("ssrf.blocked", { host, code: err.code, attempt })
          }
          if (opts.signal?.aborted || !err.retryable || attempt >= maxRetries) {
            logger.warn("supplier_http_failed", {
              host,
              code: err.code,
              attempt,
              ...(err.status ? { status: err.status } : {}),
            })
            throw err
          }
          if (
            err.retry_after_s !== undefined &&
            err.retry_after_s > maxRetryAfterS
          ) {
            logger.warn("supplier_http_failed", {
              host,
              code: err.code,
              attempt,
              retry_after_s: err.retry_after_s,
            })
            throw err
          }
          const backoff = Math.floor(
            random() *
              Math.min(LIMITS.backoffCapMs, LIMITS.backoffBaseMs * 2 ** attempt)
          )
          const delay =
            err.retry_after_s !== undefined ? err.retry_after_s * 1000 : backoff
          logger.warn("supplier_http_retry", {
            host,
            code: err.code,
            attempt,
            delay_ms: delay,
          })
          release()
          await sleep(delay, opts.signal).catch(() => {
            throw new ConnectorError("unavailable", "request aborted")
          })
          continue
        } finally {
          release()
        }
      }
    },
  }
}
