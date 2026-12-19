import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { HttpResponse } from "../supplier/contract"
import {
  HTTP_LIMITS,
  createSafeHttpClient,
  type AllowList,
} from "../supplier/http"

/**
 * Supplier image mirror (B169-01, DEC supplier-images). Visitors must never
 * load an image from a supplier host (GDPR). Each catalogue image is fetched
 * ONCE at import, through the SSRF-guarded client (https only, allow-listed
 * host, pinned and checked addresses, no redirects, 5 MiB cap, timeout),
 * validated, re-encoded to two sizes and stored under our own name
 * (`<sha256>-<width>.webp`). Re-encoding drops metadata, scripts and anything
 * that is not pixels. A failed mirror gives `null`: the product has no image,
 * the supplier URL is never kept.
 */

export const MIRROR_WIDTHS = [480, 1200] as const
export const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"] as const
/** Largest decoded picture (pixels); stops decompression bombs. */
export const MAX_INPUT_PIXELS = 40_000_000

export type MirrorFetch = {
  get(
    req: { url: string; max_bytes?: number },
    allowList: AllowList
  ): Promise<Pick<HttpResponse, "status" | "headers" | "body">>
}

export type EncodedImage = { width: number; data: Buffer }

/** Port for the image library, so rules are tested without it. */
export type ImageEncoder = (input: Buffer) => Promise<EncodedImage[]>

export type MirrorAudit = {
  sha256: string
  original_url: string
  bytes: number
  files: string[]
}

export type MirrorDeps = {
  fetch: MirrorFetch
  encode?: ImageEncoder
  /** Directory the storefront/backend serves (default IMAGE_MIRROR_DIR). */
  dir: string
  /** Public URL prefix for stored files, e.g. https://media.example/mirror */
  baseUrl: string
  onAudit?: (a: MirrorAudit) => void
}

export type MirrorResult =
  | { ok: true; url: string; urls: Record<number, string>; sha256: string }
  | { ok: false; reason: string }

/** Magic bytes of the formats we accept; the declared type alone is not trusted. */
export function sniffType(b: Buffer): (typeof ALLOWED_TYPES)[number] | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    b.length >= 8 &&
    b
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png"
  }
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString("latin1") === "RIFF" &&
    b.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp"
  }
  return null
}

const FILE = /^[0-9a-f]{64}-\d{3,4}\.webp$/

/** Default encoder: sharp, bounded input, no metadata, webp. */
export const sharpEncoder: ImageEncoder = async (input) => {
  const sharp = (await import("sharp")).default
  const out: EncodedImage[] = []
  for (const width of MIRROR_WIDTHS) {
    const data = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
    out.push({ width, data })
  }
  return out
}

export function mirrorBaseUrl(
  env: Record<string, string | undefined> = process.env
) {
  return (env.IMAGE_MIRROR_BASE_URL ?? "/static/mirror").replace(/\/+$/, "")
}

export async function mirrorImage(
  url: string,
  deps: MirrorDeps
): Promise<MirrorResult> {
  let res
  try {
    res = await deps.fetch.get(
      { url, max_bytes: HTTP_LIMITS.imageMaxBytes },
      "image"
    )
  } catch {
    return { ok: false, reason: "fetch_failed" }
  }
  if (res.status !== 200) return { ok: false, reason: "bad_status" }
  const declared = String(res.headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase()
  if (!(ALLOWED_TYPES as readonly string[]).includes(declared)) {
    return { ok: false, reason: "type_not_allowed" }
  }
  const raw = Buffer.from(res.body, "latin1")
  if (raw.length === 0 || raw.length > HTTP_LIMITS.imageMaxBytes) {
    return { ok: false, reason: "size" }
  }
  const sniffed = sniffType(raw)
  if (!sniffed || sniffed !== declared) {
    return { ok: false, reason: "type_mismatch" }
  }
  let encoded: EncodedImage[]
  try {
    encoded = await (deps.encode ?? sharpEncoder)(raw)
  } catch {
    return { ok: false, reason: "decode_failed" }
  }
  if (!encoded.length) return { ok: false, reason: "decode_failed" }

  // name from the content of the ORIGINAL bytes: same picture, same files
  const sha256 = createHash("sha256").update(raw).digest("hex")
  const urls: Record<number, string> = {}
  const files: string[] = []
  try {
    await mkdir(deps.dir, { recursive: true })
    for (const e of encoded) {
      const name = `${sha256}-${e.width}.webp`
      if (!FILE.test(name)) return { ok: false, reason: "bad_name" }
      await writeFile(path.join(deps.dir, name), e.data)
      files.push(name)
      urls[e.width] = `${deps.baseUrl}/${name}`
    }
  } catch {
    return { ok: false, reason: "store_failed" }
  }
  deps.onAudit?.({ sha256, original_url: url, bytes: raw.length, files })
  const largest = Math.max(...encoded.map((e) => e.width))
  return { ok: true, url: urls[largest], urls, sha256 }
}

/**
 * Mirrors a product's images in order. Failures are dropped, so the result
 * never holds a supplier URL; `dropped` says how many and why (no URLs).
 */
export async function mirrorImages(
  urls: string[],
  deps: MirrorDeps
): Promise<{ urls: string[]; dropped: string[] }> {
  const out: string[] = []
  const dropped: string[] = []
  for (const u of urls) {
    const r = await mirrorImage(u, deps)
    if (r.ok) out.push(r.url)
    else dropped.push(r.reason)
  }
  return { urls: out, dropped }
}

/**
 * Hosts of absolute http(s) image URLs in rendered HTML (img src, srcset,
 * og:image, JSON-LD "image") that are not in `ownHosts`. A test scans pages
 * with it; relative URLs are our own.
 */
export function foreignImageHosts(
  html: string,
  ownHosts: readonly string[]
): string[] {
  const own = new Set(ownHosts.map((h) => h.toLowerCase()))
  const found = new Set<string>()
  const IMG_EXT = /\.(?:jpe?g|png|webp|avif|gif|svg)(?:[?#]|$)/i
  // src and srcset always count; content (og:image) and JSON-LD "image" count
  const re = /\b(src|srcset|content)=["']([^"']+)["']|"image"\s*:\s*"([^"]+)"/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const attr = (m[1] ?? "image").toLowerCase()
    for (const part of (m[2] ?? m[3] ?? "").split(",")) {
      const u = part.trim().split(/\s+/)[0]
      if (!/^(?:https?:)?\/\//i.test(u)) continue
      if (attr === "content" && !IMG_EXT.test(u)) continue
      try {
        const h = new URL(u.startsWith("//") ? `https:${u}` : u).hostname
        if (!own.has(h.toLowerCase())) found.add(h.toLowerCase())
      } catch {
        /* unparsable: ignore */
      }
    }
  }
  return [...found]
}

/**
 * The mirror used by the catalogue import: SSRF-guarded client whose image
 * allow-list is IMAGE_MIRROR_SOURCE_HOSTS (the hosts we may download from once;
 * CATALOGUE_IMAGE_HOSTS stays the list of hosts the STOREFRONT may show, which
 * after the mirror is only our own). Audit lines carry the hash and original
 * URL (no personal data) to the logger.
 */
export function imageMirrorFor(
  sourceId: string,
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = (l) => console.info(l)
): (urls: string[]) => Promise<string[]> {
  const client = createSafeHttpClient({
    supplierId: `image-mirror:${sourceId}`,
    rateLimit: { requests_per_minute: 120, max_concurrent: 2 },
    env: { ...env, CATALOGUE_IMAGE_HOSTS: env.IMAGE_MIRROR_SOURCE_HOSTS },
  })
  const deps: MirrorDeps = {
    fetch: client,
    dir: env.IMAGE_MIRROR_DIR ?? "static/mirror",
    baseUrl: mirrorBaseUrl(env),
    onAudit: (a) =>
      log(
        `image-mirror sha256=${a.sha256} bytes=${a.bytes} original=${a.original_url}`
      ),
  }
  return async (urls) => {
    // Our own files (relative paths such as /demo/x.svg or an earlier mirror
    // copy) are already ours: kept in place, never fetched.
    const out: string[] = []
    for (const u of urls) {
      if (isOwnImagePath(u)) out.push(u)
      else out.push(...(await mirrorImages([u], deps)).urls)
    }
    return out
  }
}

/** A site-relative path (not protocol-relative): served by us, not a supplier. */
export function isOwnImagePath(url: string): boolean {
  // Allow-list: a single leading "/", then a safe first char (no "/", "\\", whitespace,
  // control chars), then URL-safe chars only. Encoded backslash/dot-dot are rejected too.
  if (!/^\/[A-Za-z0-9._~%-][A-Za-z0-9._~%/+@:,=&?#-]*$/.test(url)) return false
  if (url.includes("//") || url.includes("..")) return false
  return !/%(5c|2e|2f)/i.test(url)
}
