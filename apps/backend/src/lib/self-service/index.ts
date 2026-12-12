import { createHash } from "node:crypto"
import { z } from "@medusajs/framework/zod"
import { RETURN_REASON_CODES } from "../post-purchase/returns"
import { createLimiter, envInt } from "../rate-limit"
import { normaliseEmail } from "../support-intake/email"
import { MAX_EMAIL_CHARS } from "../support-intake/schema"

/**
 * Customer self-service requests (AG-016-01, commerce-operations.md section
 * 15). Guest checkout only (D-016): a customer proves an order by its display
 * id and checkout e-mail, optionally with the order-status reference and
 * token. Every route only records a request; admins and governance decide.
 */

export const SELF_SERVICE_ACTOR_ID = "customer_self_service"
export const SELF_SERVICE_BODY_LIMIT = "16kb"

export const NOT_FOUND = { code: "not_found", message: "Order not found" }
export const RECEIVED = { status: "received" } as const

// ----- limits -------------------------------------------------------------------

export const selfServiceWindowSeconds = () =>
  envInt("SELF_SERVICE_WINDOW_SECONDS", 600)

/** Every self-service call per client IP, counted before anything else. */
export const selfServiceIpLimiter = createLimiter(() => ({
  name: "self_service_ip",
  limit: envInt("SELF_SERVICE_IP_RATE_LIMIT", 20),
  windowSeconds: selfServiceWindowSeconds(),
  failMode: "closed",
}))

/**
 * Order proofs per store and display id, counted before the check, so a
 * correct guess after the limit is refused too (no e-mail oracle).
 */
export const selfServiceOrderLimiter = createLimiter(() => ({
  name: "self_service_order",
  limit: envInt("SELF_SERVICE_ORDER_RATE_LIMIT", 5),
  windowSeconds: selfServiceWindowSeconds(),
  failMode: "closed",
}))

/** Newsletter sign-ups per address hash (never the address itself). */
export const selfServiceEmailLimiter = createLimiter(() => ({
  name: "self_service_email",
  limit: envInt("SELF_SERVICE_EMAIL_RATE_LIMIT", 3),
  windowSeconds: selfServiceWindowSeconds(),
  failMode: "closed",
}))

// ----- bodies ---------------------------------------------------------------------

const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[a-z]{2,63}$/i

export const emailField = z
  .string()
  .trim()
  .max(MAX_EMAIL_CHARS)
  .regex(EMAIL, "email is invalid")

const orderProof = z
  .strictObject({
    display_id: z.number().int().min(1).max(2_147_483_647),
    email: emailField,
    order_ref: z.string().min(1).max(64).optional(),
    token: z.string().min(1).max(256).optional(),
  })
  .refine((o) => !!o.order_ref === !!o.token, {
    message: "order_ref and token go together",
    path: ["token"],
  })
export type OrderProof = z.infer<typeof orderProof>

export const CANCEL_REASONS = [
  "changed_mind",
  "ordered_by_mistake",
  "delivery_too_slow",
  "other",
] as const

export const orderLinesBody = z.strictObject({ order: orderProof })

export const cancelBody = z.strictObject({
  order: orderProof,
  reason: z.enum(CANCEL_REASONS).default("other"),
})

export const returnBody = z.strictObject({
  order: orderProof,
  reason_code: z.enum(RETURN_REASON_CODES),
  lines: z
    .array(
      z.strictObject({
        order_line_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
        quantity: z.number().int().min(1).max(1000),
      })
    )
    .min(1)
    .max(100)
    .optional(),
})

export const privacyBody = z
  .strictObject({
    kind: z.enum(["access", "deletion"]),
    email: emailField,
    language: z.enum(["nl", "de", "en"]),
    market: z
      .string()
      .regex(/^[a-z]{2}$/)
      .optional(),
    message: z.string().trim().max(5_000).optional(),
    order_ref: z.string().min(1).max(64).optional(),
    token: z.string().min(1).max(256).optional(),
  })
  .refine((b) => !!b.order_ref === !!b.token, {
    message: "order_ref and token go together",
    path: ["token"],
  })

export const signupBody = z.strictObject({
  email: emailField,
  language: z.enum(["nl", "de", "en"]).optional(),
})

export const confirmBody = z.strictObject({
  store_id: z.string().min(1).max(128),
  subject_key: z.string().min(1).max(200),
  token: z.string().min(16).max(200),
})

/** First issues of a failed parse, as one bounded message. */
export function issues(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
    .join("; ")
    .slice(0, 500)
}

// ----- order proof ------------------------------------------------------------------

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

export type ProofDeps = {
  query: Query
  /** `order_access.resolveAccess`: the cart id, or null (no oracle). */
  resolveAccess(order_ref: unknown, token: unknown): Promise<string | null>
}

export type ProvenOrder = {
  order_id: string
  identity: "order_token" | "order_email"
}

/** Canonical equality; an address that cannot be canonicalised never matches. */
export function sameEmail(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false
  try {
    const x = normaliseEmail(a)
    return x.length > 0 && x === normaliseEmail(b)
  } catch {
    return false
  }
}

/**
 * The order of `store_id` with this display id and e-mail (and, when given,
 * this order reference and token), or null. Every failure is the same null,
 * so the caller answers one 404 for all of them.
 */
export async function proveOrder(
  deps: ProofDeps,
  store_id: string,
  proof: OrderProof
): Promise<ProvenOrder | null> {
  const { data } = await deps.query.graph({
    entity: "order",
    fields: ["id", "email", "sales_channel_id"],
    filters: { display_id: proof.display_id, sales_channel_id: store_id },
  })
  const order = (data ?? []).find(
    (o) => o?.sales_channel_id === store_id && typeof o?.id === "string" && o.id
  )
  if (!order || !sameEmail(order.email, proof.email)) return null
  if (!proof.order_ref) return { order_id: order.id, identity: "order_email" }
  const cart = await deps.resolveAccess(proof.order_ref, proof.token)
  if (!cart) return null
  const { data: links } = await deps.query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cart },
  })
  return links?.[0]?.order_id === order.id
    ? { order_id: order.id, identity: "order_token" }
    : null
}

/** Rate-limit identifier for order proofs: store and display id only. */
export const proofKey = (store_id: string, display_id: number) =>
  `${store_id}:${display_id}`

// ----- cancel ---------------------------------------------------------------------

/** order_ops states from which a customer request cannot start a cancellation. */
const NOT_CANCELLABLE = new Set([
  "fulfilled",
  "completed",
  "cancelled",
  "manual_intervention",
])

type OpsRow = { status: string }
export type CancelDeps = {
  get(order_id: string, store_id: string): Promise<OpsRow>
  ensure(input: {
    order_id: string
    store_id: string
    actor: { type: "system"; id: string }
  }): Promise<{ order_ops: OpsRow }>
  transition(input: {
    order_id: string
    store_id: string
    expected_from: string
    path: string[]
    actor: { type: "system"; id: string }
    reason_code: string
  }): Promise<OpsRow>
}

export type CancelOutcome =
  | { ok: true; status: "cancellation_requested" }
  | { ok: false; code: "not_cancellable" }

const errCode = (e: unknown): string | undefined => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === "string" ? c : undefined
}

/**
 * Moves order_ops to `cancellation_requested` (parks supplier submission;
 * an admin decides). Never cancels the Medusa order and never refunds.
 * One retry when the status changed between read and write.
 */
export async function requestCancel(
  deps: CancelDeps,
  input: {
    order_id: string
    store_id: string
    identity: ProvenOrder["identity"]
    reason: (typeof CANCEL_REASONS)[number]
  }
): Promise<CancelOutcome> {
  const actor = { type: "system" as const, id: SELF_SERVICE_ACTOR_ID }
  for (let attempt = 0; ; attempt++) {
    let row: OpsRow
    try {
      row = await deps.get(input.order_id, input.store_id)
    } catch (e) {
      if (errCode(e) !== "not_found") throw e
      row = (
        await deps.ensure({
          order_id: input.order_id,
          store_id: input.store_id,
          actor,
        })
      ).order_ops
    }
    if (row.status === "cancellation_requested")
      return { ok: true, status: "cancellation_requested" }
    if (NOT_CANCELLABLE.has(row.status))
      return { ok: false, code: "not_cancellable" }
    try {
      await deps.transition({
        order_id: input.order_id,
        store_id: input.store_id,
        expected_from: row.status,
        path: ["cancellation_requested"],
        actor,
        reason_code: `customer_cancel:${input.identity}:${input.reason}`,
      })
      return { ok: true, status: "cancellation_requested" }
    } catch (e) {
      const code = errCode(e)
      if (code === "state_changed" && attempt === 0) continue
      if (code === "invalid_transition" || code === "admin_required")
        return { ok: false, code: "not_cancellable" }
      throw e
    }
  }
}

// ----- return -----------------------------------------------------------------------

/** Server-side idempotency key: the same order, lines and reason give one request. */
export function returnKey(
  order_id: string,
  lines: { order_line_id: string; quantity: number }[] | undefined,
  reason_code: string
): string {
  const norm = lines
    ? [...lines]
        .sort((a, b) => (a.order_line_id < b.order_line_id ? -1 : 1))
        .map((l) => `${l.order_line_id}=${l.quantity}`)
        .join(",")
    : "all"
  const h = createHash("sha256")
    .update(`${order_id}\n${norm}\n${reason_code}`)
    .digest("hex")
  return `selfsvc:${h.slice(0, 40)}`
}

// ----- returnable lines (AG-016-03) --------------------------------------------------

export type OrderLine = {
  order_line_id: string
  title: string
  variant_title: string | null
  quantity: number
}
export type ReturnableLine = OrderLine & { returnable_quantity: number }

/** Return statuses that no longer hold quantity: the goods stay with the customer. */
const RELEASED_RETURN_STATUSES = new Set(["rejected", "cancelled"])

/**
 * Ordered quantity minus the quantity held by every return request that is
 * not rejected or cancelled (open, authorised and closed returns all count).
 */
export function returnableLines(
  items: OrderLine[],
  returns: {
    status: string
    lines: { order_line_id: string; quantity: number }[]
  }[]
): ReturnableLine[] {
  const held = new Map<string, number>()
  for (const r of returns) {
    if (RELEASED_RETURN_STATUSES.has(r.status)) continue
    for (const l of r.lines ?? [])
      held.set(l.order_line_id, (held.get(l.order_line_id) ?? 0) + l.quantity)
  }
  return items.map((i) => ({
    ...i,
    returnable_quantity: Math.max(
      0,
      i.quantity - (held.get(i.order_line_id) ?? 0)
    ),
  }))
}

/**
 * The first refusal for a requested list against the returnable lines, or
 * null. A line id may appear once; quantities are per line.
 */
export function checkReturnLines(
  available: ReturnableLine[],
  lines: { order_line_id: string; quantity: number }[]
): "line_not_in_order" | "quantity_exceeds_order" | null {
  const seen = new Set<string>()
  for (const l of lines) {
    const line = available.find((a) => a.order_line_id === l.order_line_id)
    if (!line || seen.has(l.order_line_id)) return "line_not_in_order"
    seen.add(l.order_line_id)
    if (l.quantity > line.returnable_quantity) return "quantity_exceeds_order"
  }
  return null
}
