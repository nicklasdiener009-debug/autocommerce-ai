import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  ATTESTATION_KINDS,
  MARKETS,
  VALIDATION_STATUSES,
} from "../../../../lib/validation/types"
import { containerValidationDeps } from "../../../../lib/validation/run/medusa"
import type { ValidationDeps } from "../../../../lib/validation/run/ports"
import { ValidationError } from "../../../../lib/validation/run/run"
import type { LifecycleActor } from "../../../../lib/research/ports"
import { LifecycleError } from "../../../../modules/lifecycle"
import { ProductValidationError } from "../../../../modules/product-validation"
import { ROUTE_ID } from "../lifecycle/shared"
import { actorOf } from "../research/shared"

/**
 * Validation admin API (product-lifecycle.md sections 7.1 and 9). Medusa
 * authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Nothing here changes a price or a publication status.
 */

export const VALIDATION_PATH = "/admin/ac/validation"

export const validationAdminRateLimit = rateLimit({
  name: "validation_admin_ip",
  limit: () => envInt("VALIDATION_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const deps = (req: MedusaRequest): ValidationDeps =>
  containerValidationDeps(req.scope)

const id = z.string().regex(ROUTE_ID)
const market = z.enum(MARKETS)
/** Integer minor units or basis points; storage checks the range per kind. */
const value = z.string().regex(/^(0|[1-9][0-9]{0,11})$/)

/** Why an admin decided; a fixed list, never free text. */
export const ATTESTATION_REASONS = {
  confirmed: ["evidence_reviewed"],
  rejected: [
    "evidence_reviewed",
    "insufficient_evidence",
    "requires_follow_up",
  ],
} as const

/** A run is always for one store (section 7.2). */
export const runBody = z.strictObject({ link_id: id, store_id: id })
export const eligibilityQuery = z.strictObject({ store_id: id.optional() })
/** One run, optionally under a store scope (B134-01). */
export const runQuery = z.strictObject({ store_id: id.optional() })
export const runsQuery = z.strictObject({
  link_id: id.optional(),
  product_id: id.optional(),
  store_id: id.optional(),
  status: z.enum(VALIDATION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
})
export const shippingCostBody = z.strictObject({
  market,
  kind: z.literal("shipping_cost_minor"),
  value,
})
export const paymentFeeBody = z.strictObject({
  market,
  kind: z.enum(["payment_fee_bp", "payment_fee_fixed_minor"]),
  value,
})
const attestation = {
  kind: z.enum(ATTESTATION_KINDS),
  /** Hash of the content the admin looked at (GET /links/:link_id). */
  catalogue_hash: z.string().regex(/^[0-9a-f]{64}$/),
}
export const attestationBody = z.discriminatedUnion("decision", [
  z.strictObject({
    ...attestation,
    decision: z.literal("confirmed"),
    reason_code: z.enum(ATTESTATION_REASONS.confirmed),
  }),
  z.strictObject({
    ...attestation,
    decision: z.literal("rejected"),
    reason_code: z.enum(ATTESTATION_REASONS.rejected),
  }),
])

/**
 * Attestations and entered costs are a person's statement: only an existing,
 * signed-in admin user. A secret API key gets 403.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  if (
    auth?.actor_type === "user" &&
    typeof auth.actor_id === "string" &&
    ROUTE_ID.test(auth.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return user.id
  }
  res.status(403).json({
    code: "forbidden",
    message: "this needs a signed-in admin user",
  })
  return undefined
}

/**
 * Who may start a run: a secret API key, or an admin user that still exists.
 * A token outlives a deleted user, so the user is looked up.
 */
export async function requireRunner(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<LifecycleActor | undefined> {
  const actor = actorOf(req)
  if (actor.actor_type !== "admin") return actor
  return (await requireUser(req, res)) ? actor : undefined
}

/** Coded errors to their status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (
    e instanceof ValidationError ||
    e instanceof ProductValidationError ||
    e instanceof LifecycleError
  ) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
