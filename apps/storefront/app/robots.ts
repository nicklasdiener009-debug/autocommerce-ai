import type { MetadataRoute } from "next"
import { robotsFor } from "@/lib/seo"

// Runtime env (store hosts, indexing switch) applies per request, not at build (IR-W2-52).
export const dynamic = "force-dynamic"

export default function robots(): MetadataRoute.Robots {
  return robotsFor()
}
