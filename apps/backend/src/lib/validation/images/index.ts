import { ConnectorError } from "../../supplier/contract"
import {
  checkTarget,
  createSafeHttpClient,
  type ImageCapableHttpClient,
  type SafeHttpClientOptions,
} from "../../supplier/http"
import type { ImageFact } from "../types"
import { readImageHeader } from "./parse"

/**
 * Image facts for one product (product-lifecycle.md section 7.1, "Images").
 * Facts only: no file is stored, no content, query string or refused URL is
 * logged or returned. Every remote fetch goes through the supplier pipeline's
 * safe HTTP client (allow-list `image`, from CATALOGUE_IMAGE_HOSTS).
 */

export const MAX_IMAGES = 10
export const MAX_CONCURRENT = 3
export const IMAGE_TIMEOUT_MS = 10_000
/** Same limit as catalogue import; stored URLs are never cut. */
const MAX_URL_LENGTH = 500
const DEMO_PATH = /^\/demo\/[A-Za-z0-9._-]+\.svg$/

export type ImageCheckDeps = {
  client: ImageCapableHttpClient
  now: () => Date
  env: Record<string, string | undefined>
}

type Verdict = Omit<ImageFact, "url" | "kind">
const EMPTY: Verdict = {
  outcome: "not_checked",
  format: null,
  width: null,
  height: null,
  bytes: null,
  checked_at: null,
}

/** URL text safe to keep: no query, fragment or credentials; refused hosts keep only scheme and host. */
function safeUrl(raw: string, refusedHost: boolean): string {
  try {
    const u = new URL(raw)
    if (u.protocol !== "https:" && u.protocol !== "http:") return "invalid"
    if (refusedHost) return `${u.protocol}//${u.hostname.slice(0, 100)}/`
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, MAX_URL_LENGTH)
  } catch {
    return "invalid"
  }
}

/**
 * The storefront shows only plain URLs: no query, fragment, whitespace,
 * backslash or explicit https port (apps/storefront/lib/catalogue-image.ts).
 * The stored URL has no query, so accepting one here would hide the mismatch.
 */
function showableForm(raw: string): boolean {
  return (
    raw.length <= MAX_URL_LENGTH &&
    !/[?#\\\s]/.test(raw) &&
    !/^https:\/\/[^/]*:/i.test(raw)
  )
}

function contentTypeContradicts(
  header: string | undefined,
  format: string
): boolean {
  if (!header) return false
  const type = header.split(";")[0].trim().toLowerCase()
  if (type === "application/octet-stream" || type === "binary/octet-stream")
    return false
  const expected =
    format === "jpeg" ? ["image/jpeg", "image/jpg"] : [`image/${format}`]
  return !expected.includes(type)
}

async function checkRemote(
  raw: string,
  deps: ImageCheckDeps
): Promise<Pick<ImageFact, "url"> & Verdict> {
  const done = (
    o: Verdict["outcome"],
    refused: boolean,
    rest: Partial<Verdict> = {}
  ) => ({
    url: safeUrl(raw, refused),
    ...EMPTY,
    outcome: o,
    ...rest,
  })
  // Same checks as the client's first step; the answer tells "not listed" from "malformed or credentials".
  try {
    checkTarget(raw, "image", deps.env)
  } catch (e) {
    if (e instanceof ConnectorError && e.code === "host_not_allowed")
      return done("host_not_allowed", true)
    return done("unsafe", true)
  }
  if (!showableForm(raw)) return done("unsafe", false)
  let res
  try {
    res = await deps.client.get(
      { url: raw, method: "GET", timeout_ms: IMAGE_TIMEOUT_MS },
      "image"
    )
  } catch (e) {
    const code = e instanceof ConnectorError ? e.code : "unavailable"
    // host_not_allowed here means the pre-check passed, so the address is private.
    if (
      code === "host_not_allowed" ||
      code === "redirect_blocked" ||
      code === "config_invalid"
    )
      return done("unsafe", false)
    if (code === "too_large") return done("too_large", false)
    return done("unreachable", false)
  }
  const bytes = Buffer.from(res.body, "latin1")
  const checked_at = deps.now().toISOString()
  const header = readImageHeader(bytes)
  const base = { bytes: bytes.length, checked_at }
  if (
    !header ||
    contentTypeContradicts(
      res.headers["content-type"] ?? res.headers["Content-Type"],
      header.format
    )
  )
    return done("bad_format", false, base)
  return done("ok", false, {
    ...base,
    format: header.format,
    width: header.width,
    height: header.height,
  })
}

async function checkOne(raw: string, deps: ImageCheckDeps): Promise<ImageFact> {
  if (typeof raw !== "string") {
    return { url: "invalid", kind: "remote", ...EMPTY, outcome: "unsafe" }
  }
  if (DEMO_PATH.test(raw)) {
    return {
      url: raw,
      kind: "local_demo",
      outcome: "ok",
      format: "svg",
      width: null,
      height: null,
      bytes: null,
      checked_at: null,
    }
  }
  if (!/^https?:\/\//i.test(raw)) {
    // Any other relative or malformed URL is never fetched.
    return { url: "invalid", kind: "remote", ...EMPTY, outcome: "unsafe" }
  }
  return { kind: "remote", ...(await checkRemote(raw, deps)) }
}

/** One fact per input URL, in input order. At most 10 are looked at, 3 at a time. */
export async function checkImages(
  urls: string[],
  deps: ImageCheckDeps
): Promise<ImageFact[]> {
  const out: ImageFact[] = new Array(urls.length)
  let next = 0
  const worker = async () => {
    while (next < Math.min(urls.length, MAX_IMAGES)) {
      const i = next++
      try {
        out[i] = await checkOne(urls[i], deps)
      } catch {
        out[i] = {
          url: "invalid",
          kind: "remote",
          ...EMPTY,
          outcome: "unreachable",
        }
      }
    }
  }
  await Promise.all(Array.from({ length: MAX_CONCURRENT }, worker))
  for (let i = MAX_IMAGES; i < urls.length; i++) {
    const raw = urls[i]
    out[i] = {
      url:
        typeof raw === "string" && DEMO_PATH.test(raw)
          ? raw
          : safeUrl(String(raw), true),
      kind:
        typeof raw === "string" && DEMO_PATH.test(raw)
          ? "local_demo"
          : "remote",
      ...EMPTY,
    }
  }
  return out
}

/** The real wiring: the safe HTTP client with the `image` allow-list from `env`. */
export function createImageChecker(
  env: Record<string, string | undefined> = process.env,
  clientOptions: Partial<SafeHttpClientOptions> = {},
  now: () => Date = () => new Date()
): (urls: string[]) => Promise<ImageFact[]> {
  const client = createSafeHttpClient({
    supplierId: "catalogue-images",
    rateLimit: { requests_per_minute: 600, max_concurrent: MAX_CONCURRENT },
    env,
    ...clientOptions,
  })
  return (urls) => checkImages(urls, { client, now, env })
}

export { readImageHeader } from "./parse"
