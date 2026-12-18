import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  containerMeasurementSource,
  daysBetween,
  isDay,
  MeasurementReadError,
  type MeasurementSource,
} from "../../../../lib/analytics/read"
import { ENTRY_KINDS } from "../../../../lib/analytics/types"
import { MARKETS } from "../../../../lib/validation/types"
import {
  COMMERCE_ANALYTICS_MODULE,
  CommerceAnalyticsError,
  SOURCE_NOTE_CODES,
  type CommerceAnalyticsModuleService,
  type MeasurementReportRow,
} from "../../../../modules/commerce-analytics"
import { ROUTE_ID } from "../lifecycle/shared"

/**
 * Measurement admin API (product-lifecycle.md section 8.1). Medusa
 * authenticates every /admin route; these add strict schemas, the
 * `{code, message}` error convention and the shared limiter
 * (middlewares.ts). Nothing here changes a price, a publication status or
 * an order. Writes (`entries`, `reports`) need a signed-in admin user
 * (`requireUser`); a secret API key gets 403.
 */

export { requireUser } from "../validation/shared"

export const MEASUREMENT_PATH = "/admin/ac/measurement"

export const measurementAdminRateLimit = rateLimit({
  name: "measurement_admin_ip",
  limit: () => envInt("MEASUREMENT_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/** Longest period one request may cover, in days. */
export const MAX_PERIOD_DAYS = 366

export const source = (req: MedusaRequest): MeasurementSource =>
  containerMeasurementSource(req.scope)

export const analytics = (req: MedusaRequest) =>
  req.scope.resolve<CommerceAnalyticsModuleService>(COMMERCE_ANALYTICS_MODULE)

const id = z.string().regex(ROUTE_ID)
const day = z.string().refine(isDay, "must be a date YYYY-MM-DD")
const period = {
  store_id: id,
  market: z.enum(MARKETS),
  from: day,
  to: day,
}
const periodRule = <T extends { from: string; to: string }>(s: z.ZodType<T>) =>
  s
    .refine((p) => p.from <= p.to, {
      message: "from must not be after to",
      path: ["to"],
    })
    .refine((p) => daysBetween(p.from, p.to) <= MAX_PERIOD_DAYS, {
      message: `a period covers at most ${MAX_PERIOD_DAYS} days`,
      path: ["to"],
    })

export const productsQuery = periodRule(z.strictObject(period))
export const reportBody = periodRule(z.strictObject(period))

/** Storage checks the value per kind (amount or date); this checks the shape. */
export const entryBody = z.strictObject({
  kind: z.enum(ENTRY_KINDS),
  store_id: id,
  order_id: id.nullable().optional(),
  order_line_id: id.nullable().optional(),
  value: z.string().max(32),
  source_note_code: z.enum(SOURCE_NOTE_CODES),
})

/**
 * An order's cumulative refund on its lines, VAT included, split over the
 * lines by `refund-split-v1` (4.7.1).
 */
export const orderRefundBody = z.strictObject({
  store_id: id,
  order_id: id,
  gross_refund_minor: z.string().regex(/^(0|[1-9][0-9]{0,11})$/),
  /** The order's refund the caller saw before; 409 when it changed since. */
  expected_previous_gross_minor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,11})$/)
    .optional(),
  /**
   * 4.7.2 (PROPOSED): the order's cumulative shipping refund, VAT included,
   * at most the shipping the customer paid. Omitted: unchanged.
   */
  shipping_refund_minor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,11})$/)
    .optional(),
  /** The shipping refund the caller saw; 409 when it changed since. */
  expected_previous_shipping_minor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,11})$/)
    .optional(),
  /** Unique per store; a replay with the same key writes nothing. */
  idempotency_key: z.string().regex(/^[A-Za-z0-9_:.-]{8,128}$/),
  source_note_code: z.enum(SOURCE_NOTE_CODES),
})

/** 404 unless the store exists (a sales channel until `store_profile`). */
export async function requireStore(
  req: MedusaRequest,
  res: MedusaResponse,
  store_id: string
): Promise<boolean> {
  if (await source(req).storeExists(store_id)) return true
  res.status(404).json({ code: "store_not_found", message: "store not found" })
  return false
}

/** A stored report as the API returns it. */
export const reportView = (r: MeasurementReportRow) => ({
  id: r.id,
  store_id: r.store_id,
  market: r.market,
  period_from: r.period_from.toISOString(),
  period_to: r.period_to.toISOString(),
  rule_version: r.rule_version,
  generated_at: r.generated_at.toISOString(),
  body: r.body,
})

/** CommerceAnalyticsError and MeasurementReadError (`period_too_large`, 422) to its status and `{code, message}`; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (
    e instanceof CommerceAnalyticsError ||
    e instanceof MeasurementReadError
  ) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
