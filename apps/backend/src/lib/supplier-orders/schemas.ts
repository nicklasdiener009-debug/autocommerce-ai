import { z } from "@medusajs/framework/zod"
import { SupplierOrderError } from "./errors"
import type {
  SupplierFulfilment,
  SupplierOrderAck,
  SupplierOrderRequest,
  SupplierOrderSnapshot,
  SupplierRefundInfo,
  SupplierReturnAck,
  SupplierTracking,
} from "./types"

/**
 * zod schemas for everything a supplier sends back (contract 4.3: "every
 * response is validated with zod before use"). Supplier data is untrusted:
 * strict objects, bounded strings, integer minor units, ISO dates.
 */

/** Largest amount the supplier_order columns store (integer column). */
export const MAX_MINOR = 2_147_483_647

export const minor = z.number().int().min(0).max(MAX_MINOR)
export const currency = z.string().regex(/^[a-z]{3}$/)
export const country = z.string().regex(/^[A-Z]{2}$/)
/** External references: opaque, printable, bounded. */
export const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/)
export const code = z.string().regex(/^[a-z0-9_.-]{1,64}$/)
export const isoDate = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date")
export const quantity = z.number().int().min(1).max(1000)
export const trackingNumber = z.string().regex(/^[A-Za-z0-9-]{4,64}$/)

export const supplierOrderRequestSchema = z.strictObject({
  supplier_order_id: ref,
  order_ref: ref,
  currency,
  destination_country: country,
  lines: z
    .array(
      z.strictObject({
        line_ref: ref,
        supplier_variant_ref: ref,
        quantity,
        expected_cost_minor: minor,
      })
    )
    .min(1)
    .max(200),
}) satisfies z.ZodType<SupplierOrderRequest>

export const ackSchema = z.strictObject({
  external_order_ref: ref,
  status: z.literal("accepted"),
  confirmed_cost_minor: minor,
  currency,
  accepted_at: isoDate,
}) satisfies z.ZodType<SupplierOrderAck>

export const snapshotSchema = z.strictObject({
  external_order_ref: ref,
  idempotency_key: z.string().max(200).nullable(),
  status: z.enum([
    "accepted",
    "processing",
    "shipped",
    "cancelled",
    "rejected",
  ]),
  confirmed_cost_minor: minor.nullable(),
  currency,
}) satisfies z.ZodType<SupplierOrderSnapshot>

export const fulfilmentSchema = z.strictObject({
  external_shipment_ref: ref,
  lines: z
    .array(z.strictObject({ supplier_variant_ref: ref, quantity }))
    .min(1)
    .max(200),
  carrier_code: code.nullable(),
  tracking_number: trackingNumber.nullable(),
  /** Checked against the carrier allow-list before it is stored. */
  tracking_url: z.string().max(2048).nullable(),
  shipped_at: isoDate,
}) satisfies z.ZodType<SupplierFulfilment>

export const trackingSchema = z.strictObject({
  external_shipment_ref: ref,
  status: z.enum([
    "pending",
    "in_transit",
    "out_for_delivery",
    "delivered",
    "exception",
    "lost",
    "returned_to_sender",
  ]),
  observed_at: isoDate,
  raw_code: code.nullable(),
  estimated_delivery: isoDate.nullable(),
}) satisfies z.ZodType<SupplierTracking>

export const returnAckSchema = z.strictObject({
  external_return_ref: ref,
  status: z.enum(["requested", "authorised", "refused"]),
}) satisfies z.ZodType<SupplierReturnAck>

export const refundInfoSchema = z.strictObject({
  external_refund_ref: ref,
  amount_minor: minor,
  currency,
  status: z.enum(["pending", "succeeded", "failed"]),
}) satisfies z.ZodType<SupplierRefundInfo>

export const cancelResultSchema = z.strictObject({
  outcome: z.enum(["cancelled", "refused", "unknown"]),
  /** Amount the supplier refunds for a cancel, when it says (IR-W2-99 M2). */
  refunded_minor: z.number().int().min(0).max(MAX_MINOR).optional(),
})

/**
 * Parses a supplier response or throws SupplierOrderError invalid_response.
 * `forCreate` marks the error not retryable: the supplier may hold the order.
 */
export function parseResponse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw)
  if (r.success) return r.data
  throw new SupplierOrderError(
    "invalid_response",
    "invalid_response",
    false,
    "supplier response did not match the schema"
  )
}
