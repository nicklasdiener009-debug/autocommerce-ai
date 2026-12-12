import type { MedusaRequest } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { OPS_EXCEPTION_MODULE } from "../../../../modules/ops-exception"
import {
  EXCEPTION_KINDS,
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  NOTE_CODES,
} from "../../../../modules/ops-exception/rules"
import type OpsExceptionModuleService from "../../../../modules/ops-exception/service"
import { id } from "../finance/shared"

/**
 * Exception queue admin API (commerce-operations.md 4.6). Reads take the
 * store scope from `store_id`; resolve, dismiss and note need a signed-in
 * admin user (API keys get 403). Shared limiter in middlewares.ts.
 */
export const EXCEPTIONS_PATH = "/admin/ac/exceptions"

export const exceptionsAdminRateLimit = rateLimit({
  name: "exceptions_admin_ip",
  limit: () => envInt("EXCEPTIONS_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const exceptions = (req: MedusaRequest) =>
  req.scope.resolve<OpsExceptionModuleService>(OPS_EXCEPTION_MODULE)

export const listQuery = z.strictObject({
  store_id: id,
  status: z.enum(EXCEPTION_STATUSES).optional(),
  kind: z.enum(EXCEPTION_KINDS).optional(),
  severity: z.enum(EXCEPTION_SEVERITIES).optional(),
  order_id: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
})

export const decisionBody = z.strictObject({
  store_id: id,
  note_code: z.enum(NOTE_CODES),
})
