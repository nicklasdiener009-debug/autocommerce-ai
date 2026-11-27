import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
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
 * Rate-limit hook for the admin import routes.
 * TODO(AG-003-04): replace the body with the shared Redis rate limiter once
 * it is on main (CEO instruction: do not write a separate limiter here).
 */
export function catalogueImportRateLimit(
  _req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  next()
}
