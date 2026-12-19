import type { NextConfig } from "next"
import { parseImageHosts, toRemotePatterns } from "./lib/image-hosts"

/**
 * Report-only CSP (B119-02): reports violations without blocking, so it can be
 * tightened from real reports before it is enforced. Next.js inlines scripts
 * and styles, hence 'unsafe-inline' until nonces are in place (GUESS: Stripe
 * redirects need no script/connect allowance, as checkout is a hosted page).
 */
export const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.stripe.com",
].join("; ")

/** One year; no includeSubDomains and no preload until the owner confirms every subdomain is https (B130-02). Ignored by browsers over plain http. */
export const HSTS = "max-age=31536000"

/** Security headers for every response (security review S-01, B119-02). HSTS only in production builds so local http dev never pins; the TLS proxy may also set it. */
export const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value:
      "frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com",
  },
  { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: HSTS }]
    : []),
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
