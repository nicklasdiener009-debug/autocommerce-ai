import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { containerResearchDeps } from "../../../../lib/research/medusa"
import type {
  LifecycleActor,
  ResearchDeps,
} from "../../../../lib/research/ports"
import { ResearchRulesError } from "../../../../lib/research/rules"
import { MAX_IDS, ResearchError } from "../../../../lib/research/run"

/**
 * Research admin API (product-lifecycle.md section 5.2). Medusa authenticates
 * every /admin route; the shared limiter applies (middlewares.ts). Errors
 * follow section 9: `{code, message}`, 400 validation, 404 unknown ID, 409
 * gate not met. Nothing here publishes, changes a price or approves.
 */

export const RESEARCH_PATH = "/admin/ac/research"

export const researchAdminRateLimit = rateLimit({
  name: "research_admin_ip",
  limit: () => envInt("RESEARCH_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const deps = (req: MedusaRequest): ResearchDeps =>
  containerResearchDeps(req.scope)

export const ID = /^[A-Za-z0-9_]{1,64}$/

const ids = z.array(z.string().regex(ID)).min(1).max(MAX_IDS)

export const generateBody = z.strictObject({})
export const scoreBody = z.strictObject({ candidate_ids: ids.optional() })
export const reportBody = z.strictObject({ candidate_ids: ids.optional() })
export const assumptionBody = z.strictObject({
  key: z.enum([
    "selling_price_eur_minor",
    "selling_price_vat_basis",
    "cost_vat_basis",
  ]),
  value: z.string().min(1).max(32),
  // Free text for the operator's reason, at most 500 characters. It must not
  // contain personal data (names, emails, phone numbers, addresses), as for
  // approval notes (product-lifecycle.md section 5.1); it is stored and shown
  // in candidate detail.
  note: z.string().max(500).optional(),
})

type Auth = { actor_id?: string; actor_type?: string }
const authOf = (req: MedusaRequest): Auth | undefined =>
  (req as MedusaRequest & { auth_context?: Auth }).auth_context

/** Lifecycle actor: a signed-in user is `admin`; a secret API key is `agent`. */
export function actorOf(req: MedusaRequest): LifecycleActor {
  const a = authOf(req)
  return {
    actor_type: a?.actor_type === "user" ? "admin" : "agent",
    actor_id: a?.actor_id ?? "unknown",
  }
}

/** True when the signed-in user still exists (listUsers skips deleted users). */
async function userExists(req: MedusaRequest, id: string): Promise<boolean> {
  if (!ID.test(id)) return false
  const [user] = await req.scope
    .resolve(Modules.USER)
    .listUsers({ id }, { take: 1 })
  return !!user
}

/**
 * Assumptions are operator-entered: only a signed-in admin user that still
 * exists (403 otherwise, as approvals do; RS-L1).
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const a = authOf(req)
  if (
    a?.actor_type === "user" &&
    a.actor_id &&
    (await userExists(req, a.actor_id))
  )
    return a.actor_id
  res.status(403).json({
    code: "forbidden",
    message: "an assumption needs a signed-in admin user",
  })
  return undefined
}

/**
 * Every research write: a user actor must still exist (a deleted admin's token
 * stays valid until it expires). A secret API key (Medusa actor_type
 * `api-key`, lifecycle actor `agent`) passes. Any other or missing actor is
 * refused (fail closed).
 */
export async function requireActiveActor(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<boolean> {
  const a = authOf(req)
  if (a?.actor_type === "api-key" && a.actor_id) return true
  if (
    a?.actor_type === "user" &&
    a.actor_id &&
    (await userExists(req, a.actor_id))
  )
    return true
  res.status(403).json({
    code: "forbidden",
    message: "an existing admin user or a secret API key is needed",
  })
  return false
}

export function parseBody<T>(
  schema: z.ZodType<T>,
  req: MedusaRequest,
  res: MedusaResponse
): T | undefined {
  const r = schema.safeParse(req.body ?? {})
  if (r.success) return r.data
  const issue = r.error.issues[0]
  res.status(400).json({
    code: "invalid_request",
    message: `${issue.path.join(".") || "body"}: ${issue.message}`.slice(
      0,
      300
    ),
  })
  return undefined
}

export function validId(
  res: MedusaResponse,
  id: unknown,
  what: string
): id is string {
  if (typeof id === "string" && ID.test(id)) return true
  res.status(404).json({ code: "not_found", message: `${what} not found` })
  return false
}

export function intQuery(v: unknown, def: number, min: number, max: number) {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : def
}

export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof ResearchError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  if (e instanceof ResearchRulesError) {
    res
      .status(500)
      .json({ code: e.code, message: "research rules are misconfigured" })
    return
  }
  // The lifecycle module's coded errors (LifecycleError: gate_not_met 409 ...).
  const coded = e as { code?: unknown; status?: unknown; name?: unknown }
  if (
    coded?.name === "LifecycleError" &&
    typeof coded.code === "string" &&
    /^[a-z_]{1,64}$/.test(coded.code) &&
    typeof coded.status === "number" &&
    coded.status >= 400 &&
    coded.status < 500
  ) {
    res
      .status(coded.status)
      .json({ code: coded.code, message: coded.code.replace(/_/g, " ") })
    return
  }
  throw e
}
