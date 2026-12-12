import type { MetadataRoute } from "next"
import { indexingEnabled, siteUrl } from "@/lib/seo"

export default function robots(): MetadataRoute.Robots {
  if (!indexingEnabled()) return { rules: { userAgent: "*", disallow: "/" } }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/*/cart", "/*/checkout", "/*/order/", "/switch-market"],
    },
    sitemap: `${siteUrl()}/sitemap.xml`,
  }
}
