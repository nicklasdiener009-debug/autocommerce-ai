import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    // Unmatched URLs and unsupported locale prefixes (multiple root layouts).
    globalNotFound: true,
  },
}

export default nextConfig
