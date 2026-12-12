import type { MetadataRoute } from "next"
import { robotsFor } from "@/lib/seo"
import { connection } from "next/server"

// Runtime env (store hosts, indexing switch) applies per request, not at
// build (IR-W2-52). cacheComponents forbids `dynamic`, so connection() opts in.
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection()
  return robotsFor()
}
