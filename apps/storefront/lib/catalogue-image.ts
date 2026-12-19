// One place that decides which catalogue image URLs the storefront shows:
// its own /demo/*.svg placeholders and https images on an allow-listed host.
import { parseImageHosts } from "./image-hosts"

const REMOTE_EXTENSION = /\.(?:jpe?g|png|webp|avif)$/i
// Own files only: the /demo placeholders and the supplier-image mirror
// (B169-01/11: /static/mirror/<sha256>-<width>.webp, served by Caddy).
const LOCAL_IMAGE =
  /^(?:\/demo\/[A-Za-z0-9._-]+\.svg|\/static\/mirror\/[0-9a-f]{64}-(?:480|1200)\.webp)$/

/**
 * Hosts the build allowed, inlined by next.config.ts as STOREFRONT_IMAGE_HOSTS.
 * The image optimizer reads CATALOGUE_IMAGE_HOSTS again at `next start`, so set
 * the same value for build and start (the Dockerfile does).
 */
export function configuredImageHosts(): string[] {
  return parseImageHosts(process.env.STOREFRONT_IMAGE_HOSTS)
}

/**
 * Absolute URLs pointing at a `/demo/` path are reduced to that path (as the
 * API returns them with the storefront origin); anything else is rejected.
 */
export function toLocalImagePath(
  url: string | null | undefined
): string | null {
  if (!url) return null
  let path = url
  if (/^https?:\/\//i.test(url)) {
    try {
      path = new URL(url).pathname
    } catch {
      return null
    }
  }
  return LOCAL_IMAGE.test(path) ? path : null
}

/**
 * Return the URL to render, or null (the image is dropped, the page is not
 * affected). Remote: https, allow-listed host, no port, credentials, query or
 * fragment, and a jpg, jpeg, png, webp or avif path. Hosts are compared after
 * URL parsing, so case and punycode are normalised and lookalikes never match.
 */
export function toImageSrc(
  url: string | null | undefined,
  hosts: string[] = configuredImageHosts()
): string | null {
  if (!url) return null
  const local = toLocalImagePath(url)
  if (local) return local
  if (
    !/^https:\/\//i.test(url) ||
    /[?#\\\s]/.test(url) ||
    /^https:\/\/[^/]*:/i.test(url)
  )
    return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !hosts.includes(parsed.hostname) ||
    !REMOTE_EXTENSION.test(parsed.pathname)
  ) {
    return null
  }
  return parsed.href
}

export function isRemoteImage(src: string): boolean {
  return src.startsWith("https://")
}
