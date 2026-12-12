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
      // Next.js docs (image.md): SVG is rejected by default, redirects are
      // followed up to 3 times without re-checking remotePatterns, the
      // response limit is 50 MB, and local IPs are refused by default
      // (dangerouslyAllowLocalIP). Set the safe values explicitly.
      dangerouslyAllowSVG: false,
      dangerouslyAllowLocalIP: false,
      maximumRedirects: 0,
      maximumResponseBody: 5 * 1024 * 1024,
      // B115-07: pin the optimizer output so one VPS cannot be made to encode
      // and store unbounded variants. WebP only: AVIF is ~20 % smaller but
      // much slower to encode on first request and doubles the disk cache.
      // Quality 75 only (the Next 16 default, stated so it cannot drift).
      // Widths: product images are shown at most ~960 CSS px, so 2048/3840
      // are dropped. Disk cache capped at 500 MB (default is unbounded).
      formats: ["image/webp" as const],
      qualities: [75],
      deviceSizes: [640, 750, 828, 1080, 1200, 1920],
      minimumCacheTTL: 14400,
      maximumDiskCacheSize: 500_000_000,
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
