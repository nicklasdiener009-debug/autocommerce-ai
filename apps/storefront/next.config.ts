import type { NextConfig } from "next"
import { parseImageHosts, toRemotePatterns } from "./lib/image-hosts"

/** Security headers for every response (security review S-01). HSTS is set by the TLS proxy. */
export const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value:
      "frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
]

/**
 * Remote catalogue images (risk R-030): only https hosts listed in
 * CATALOGUE_IMAGE_HOSTS. An invalid entry throws and fails the build. Empty or
 * unset allows nothing beyond the local /demo/*.svg files.
 * This file runs twice: at build time (the list is inlined into the pages) and
 * at `next start` (the image optimizer uses it). Both need the same value.
 */
export function buildImageConfig(rawHosts: string | undefined) {
  const hosts = parseImageHosts(rawHosts)
  return {
    hosts,
    images: {
      remotePatterns: toRemotePatterns(hosts),
      // B146-04: remote catalogue images are served as AVIF, else WebP.
      formats: ["image/avif", "image/webp"] as ("image/avif" | "image/webp")[],
      // Next.js docs (image.md): SVG is rejected by default, redirects are
      // followed up to 3 times without re-checking remotePatterns, the
      // response limit is 50 MB, and local IPs are refused by default
      // (dangerouslyAllowLocalIP). Set the safe values explicitly.
      dangerouslyAllowSVG: false,
      dangerouslyAllowLocalIP: false,
      maximumRedirects: 0,
      maximumResponseBody: 5 * 1024 * 1024,
    },
  }
}

const imageConfig = buildImageConfig(process.env.CATALOGUE_IMAGE_HOSTS)

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  images: imageConfig.images,
  // Public, non-secret: the validated allow-list for lib/catalogue-image.ts.
  env: { STOREFRONT_IMAGE_HOSTS: imageConfig.hosts.join(",") },
  experimental: {
    // Unmatched URLs and unsupported locale prefixes (multiple root layouts).
    globalNotFound: true,
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }]
  },
}

export default nextConfig
