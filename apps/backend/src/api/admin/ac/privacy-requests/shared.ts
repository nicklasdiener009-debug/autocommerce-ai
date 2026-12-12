import { canonicaliseEmail } from "../../../../lib/email/canonical"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  EmailHashKeyMissing,
  emailHash,
  emailHashKey,
} from "../../../../lib/support-intake/email"
import {
  medusaOrderWithEmail,
  type RequesterDeps,
} from "../../../../lib/support-intake/requester"
import { ORDER_ACCESS_MODULE } from "../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../modules/order-access/service"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { PRIVACY_REQUEST_MODULE } from "../../../../modules/privacy-request"
import {
  MAX_DETAILS_CHARS,
  PRIVACY_KINDS,
  PRIVACY_STATUSES,
  PrivacyRequestError,
  REJECT_REASONS,
  RESOLUTIONS,
  type PrivacyActor,
} from "../../../../modules/privacy-request/rules"
import type PrivacyRequestModuleService from "../../../../modules/privacy-request/service"
import { SupportError } from "../../../../modules/support"
import { ROUTE_ID } from "../lifecycle/shared"
import { actorOf } from "../support/shared"

/**
 * Privacy request admin API (AG-010-02). Medusa authenticates every /admin
 * route; the shared limiter applies (middlewares.ts). The store scope comes
 * from the `x-ac-store-id` header (the support API's `storeScope`) and the
 * module filters by it in SQL. Start, export, complete and reject are
 * decisions: they need a signed-in admin user, API keys get 403. Nothing
 * here sends anything or deletes an order.
 */

export const PRIVACY_REQUESTS_PATH = "/admin/ac/privacy-requests"

export { storeScope, requireUser } from "../support/shared"

export const privacyAdminRateLimit = rateLimit({
  name: "privacy_admin_ip",
  limit: () => envInt("PRIVACY_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const privacy = (req: MedusaRequest) =>
  req.scope.resolve<PrivacyRequestModuleService>(PRIVACY_REQUEST_MODULE)

/** Admin user → admin, API key → system (contract 2.2). */
export const privacyActor = (req: MedusaRequest): PrivacyActor => actorOf(req)

const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[a-z]{2,63}$/i
const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(EMAIL)
  .refine((v) => canonicaliseEmail(v) !== null, "email is invalid")
const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

export const listQuery = z.strictObject({
  status: z.enum(PRIVACY_STATUSES).optional(),
  kind: z.enum(PRIVACY_KINDS).optional(),
  overdue: z.enum(["true", "false"]).optional(),
  ...page,
})

/** A request received outside the storefront (e-mail, letter), recorded by an admin. */
export const createBody = z.strictObject({
  kind: z.enum(PRIVACY_KINDS),
  email,
  language: z.enum(["nl", "de", "en"]),
  market: z
    .string()
    .regex(/^[a-z]{2}$/)
    .nullable()
    .optional(),
  details: z.string().trim().min(1).max(MAX_DETAILS_CHARS),
})

export const verifyBody = z.strictObject({
  order_ref: z.string().min(1).max(64),
  token: z.string().min(1).max(256),
})
export const emptyBody = z.strictObject({})
export const completeBody = z.strictObject({
  resolution: z.enum(RESOLUTIONS),
  corrected_email: email.optional(),
})
export const rejectBody = z.strictObject({ reason: z.enum(REJECT_REASONS) })

export function pathId(value: string | undefined): string | undefined {
  return value && ROUTE_ID.test(value) ? value : undefined
}

/** Module errors to their status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof PrivacyRequestError || e instanceof SupportError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}

/** Medusa order fields that hold personal data; values stay in Medusa (legal retention). */
export const ORDER_PERSONAL_FIELDS = [
  "email",
  "shipping_address",
  "billing_address",
  "items",
  "payment_collections",
] as const

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/** Order-token check with the order's e-mail (app container; read only). */
export function requesterDeps(req: MedusaRequest): RequesterDeps {
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  return {
    resolveAccess: (ref, token) => orderAccess.resolveAccess(ref, token),
    orderForCart: medusaOrderWithEmail(
      req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
    ),
  }
}

/**
 * The address HMAC, or a 503 `hash_key_missing` answer (and undefined) when
 * SUPPORT_EMAIL_HASH_KEY is not configured outside development and test.
 */
export function hashOr503(
  res: MedusaResponse,
  email: string
): string | undefined {
  return hashReady(res) ? emailHash(email) : undefined
}

/** True when addresses can be hashed; else answers 503 `hash_key_missing`. */
export function hashReady(res: MedusaResponse): boolean {
  try {
    emailHashKey()
    return true
  } catch (e) {
    if (!(e instanceof EmailHashKeyMissing)) throw e
    res.status(503).json({
      code: "hash_key_missing",
      message: "SUPPORT_EMAIL_HASH_KEY is not configured",
    })
    return false
  }
}
