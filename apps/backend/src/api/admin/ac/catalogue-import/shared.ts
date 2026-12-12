import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { LIMITS } from "../../../../modules/catalogue-import/lib/schema"

/** Admin import API (docs/architecture/catalogue-import.md section 2). */

export const IMPORT_PATH = "/admin/ac/catalogue-import"
/** JSON body limit: the 5 MB file plus JSON escaping overhead. */
export const BODY_LIMIT = "6mb"

export const importBodySchema = z.strictObject({
  format: z.enum(["csv", "json"]).optional(),
  filename: z.string().max(200).optional(),
  content: z.string().min(1).max(LIMITS.fileBytes),
  apply: z.boolean().optional(),
  confirm_updates: z.boolean().optional(),
  publish: z.boolean().optional(),
})

/**
 * Shared Redis rate limit for the admin import routes (AG-003-04 limiter,
 * checkout-hardening.md section 4): per client IP, fail closed when Redis is
 * down. CATALOGUE_IMPORT_RATE_LIMIT hits per RATE_LIMIT_WINDOW_SECONDS.
 */
export const catalogueImportRateLimit = rateLimit({
  name: "catalogue_import_ip",
  limit: () => envInt("CATALOGUE_IMPORT_RATE_LIMIT", 30),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})
