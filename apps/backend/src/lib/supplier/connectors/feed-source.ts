import { constants as fsConstants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { ConnectorError, type ConnectorContext } from "../contract"
import { HTTP_LIMITS, expectContentType } from "../http"
import { authHeaders } from "./auth"

/**
 * Reads a CSV or JSON feed from its configured source (supplier-pipeline.md
 * section 3): `upload` (content passed by the admin API or CLI), `file`
 * (inside SUPPLIER_FEED_DIR only) or `https` (through the safe HTTP client).
 * Feeds are at most 5 MB and must be valid UTF-8; a BOM is dropped.
 */

export const FEED_MAX_BYTES = HTTP_LIMITS.feedMaxBytes

/** Same rule as the registry schema; re-checked here because config is data. */
const FEED_PATH = /^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

function decode(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new ConnectorError("parse_error", "feed is not valid UTF-8")
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return (
    rel !== "" &&
    !rel.startsWith("..") &&
    !isAbsolute(rel) &&
    !rel.split(sep).includes("..")
  )
}

export async function readFeedFile(
  feedDir: string | undefined,
  relPath: string,
  maxBytes = FEED_MAX_BYTES
): Promise<string> {
  if (!feedDir)
    throw new ConnectorError("config_invalid", "SUPPLIER_FEED_DIR is not set")
  if (!FEED_PATH.test(relPath) || relPath.length > 255) {
    throw new ConnectorError(
      "config_invalid",
      "feed path must be relative without '..'"
    )
  }
  let rootReal: string
  try {
    rootReal = await realpath(feedDir)
  } catch {
    throw new ConnectorError(
      "config_invalid",
      "SUPPLIER_FEED_DIR does not exist"
    )
  }
  const lexical = resolve(rootReal, relPath)
  if (!inside(rootReal, lexical)) {
    throw new ConnectorError(
      "config_invalid",
      "feed path leaves SUPPLIER_FEED_DIR"
    )
  }
  let real: string
  try {
    real = await realpath(lexical)
  } catch {
    throw new ConnectorError("unavailable", "feed file not found")
  }
  // Symlinks are resolved and the result re-checked: a link pointing outside is refused.
  if (!inside(rootReal, real)) {
    throw new ConnectorError(
      "config_invalid",
      "feed path resolves outside SUPPLIER_FEED_DIR"
    )
  }
  let handle
  try {
    // O_NOFOLLOW: the final component cannot be swapped for a symlink after the check.
    handle = await open(
      real,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
    )
  } catch {
    throw new ConnectorError("unavailable", "feed file cannot be opened")
  }
  try {
    const st = await handle.stat()
    if (!st.isFile())
      throw new ConnectorError("config_invalid", "feed path is not a file")
    if (st.size > maxBytes)
      throw new ConnectorError("too_large", `feed exceeds ${maxBytes} bytes`)
    const buf = Buffer.alloc(st.size)
    const { bytesRead } = await handle.read(buf, 0, st.size, 0)
    return decode(buf.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

export async function loadFeed(
  ctx: ConnectorContext,
  kind: "csv" | "json" | "xml",
  env: Record<string, string | undefined>
): Promise<string> {
  const feed = ctx.supplier.feed
  switch (feed.kind) {
    case "upload": {
      if (typeof ctx.upload !== "string") {
        throw new ConnectorError("config_invalid", "upload feed needs content")
      }
      if (Buffer.byteLength(ctx.upload, "utf8") > FEED_MAX_BYTES) {
        throw new ConnectorError(
          "too_large",
          `feed exceeds ${FEED_MAX_BYTES} bytes`
        )
      }
      return ctx.upload.charCodeAt(0) === 0xfeff
        ? ctx.upload.slice(1)
        : ctx.upload
    }
    case "file":
      return readFeedFile(env.SUPPLIER_FEED_DIR, feed.path)
    case "https": {
      const res = await ctx.http.get(
        { url: feed.url, headers: authHeaders(ctx), max_bytes: FEED_MAX_BYTES },
        "feed"
      )
      expectContentType(res, kind)
      return res.body
    }
  }
}
