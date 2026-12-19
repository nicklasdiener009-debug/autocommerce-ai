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

/** Order proofs per canonical e-mail, counted before the check (IR-W2-54 M1). */
export const selfServiceProofEmailLimiter = createLimiter(() => ({
  name: "self_service_proof_email",
  limit: envInt("SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT", 10),
  windowSeconds: selfServiceWindowSeconds(),
  failMode: "closed",
}))

/** All order proofs of one store: a global budget against spraying (IR-W2-54 M1). */
export const selfServiceStoreProofLimiter = createLimiter(() => ({
  name: "self_service_store_proof",
  limit: envInt("SELF_SERVICE_STORE_PROOF_RATE_LIMIT", 300),
  windowSeconds: selfServiceWindowSeconds(),
  failMode: "closed",
}))

/**
 * One confirmation mail per address and store per cooldown (IR-W2-54 L1);
 * a refused hit answers the normal 202 without writing or mailing.
 */
export const signupCooldownLimiter = createLimiter(() => ({
  name: "self_service_signup_cooldown",
  limit: 1,
  windowSeconds: envInt("SELF_SERVICE_SIGNUP_COOLDOWN_SECONDS", 86_400),
  failMode: "closed",
}))

/**
 * One privacy request per address, kind and store per cooldown (IR-W2-54
 * L2); a refused hit answers the normal 202 without creating anything.
 */
export const privacyCooldownLimiter = createLimiter(() => ({
  name: "self_service_privacy_cooldown",
  limit: 1,
  windowSeconds: envInt("SELF_SERVICE_PRIVACY_COOLDOWN_SECONDS", 604_800),
  failMode: "closed",
}))

/** Newsletter sign-ups and privacy requests per address (never the address itself). */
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

/** POST /store/ac/self-service/order-lines (AG-016-02; needs an order_token proof). */
export const orderLinesBody = z.strictObject({ order: orderProof })

export const cancelBody = z.strictObject({
  order: orderProof,
  reason: z.enum(CANCEL_REASONS).default("other"),
  language: z.enum(["nl", "de", "en"]).default("en"),
})

/**
 * Case text for a cancel request proven by e-mail only (IR-W2-54 M1): it
 * becomes a support case for an admin and never parks supplier submission.
 * Ids and codes only, no personal data.
 */
export function cancelCaseText(order_id: string, reason: string): string {
  return `Cancellation request (self-service, e-mail proof only) for order ${order_id}, reason ${reason}. Fulfilment was not paused; an admin decides.`
}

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
    .refine(
      (ls) => new Set(ls.map((l) => l.order_line_id)).size === ls.length,
      "each order line appears once"
    )
    .optional(),
})

/**
 * POST /store/ac/self-service/withdrawal-request (B162-04a, § 356a BGB,
 * Art. 11a CRD): the consumer's name, the contract (order proof) and the
 * e-mail for the acknowledgement. No reason is asked: withdrawal needs none.
 * Without `lines` the whole order is withdrawn.
 */
export const withdrawalBody = z.strictObject({
  order: orderProof,
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\u0000-\u001f<>]+$/, "name is invalid"),
  language: z.enum(["nl", "de"]).default("nl"),
  lines: returnBody.shape.lines,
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

/** Limiter identifier for an address: canonical form, else trimmed lower case. */
export function emailLimitKey(email: string): string {
  try {
    return normaliseEmail(email)
  } catch {
    return email.trim().toLowerCase()
  }
}

/**
 * The order a reference and token resolve to, if it is the order with the
 * proof's display id; else null. Always runs all three lookups when a
 * reference is given, so the time does not depend on whether the token or
 * e-mail matched (IR-W2-54 L3). Holding a token of one order therefore never
 * helps against another order's limits (L4).
 */
export async function tokenOrder(
  deps: ProofDeps,
  proof: Pick<OrderProof, "order_ref" | "token" | "display_id">,
  store_id: string
): Promise<string | null> {
  if (!proof.order_ref) return null
  const cart = await deps.resolveAccess(proof.order_ref, proof.token)
  const { data: links } = await deps.query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cart ?? "cart_none" },
  })
  const linked = cart ? links?.[0]?.order_id : undefined
  const { data } = await deps.query.graph({
    entity: "order",
    fields: ["id", "display_id", "sales_channel_id"],
    filters: {
      id: typeof linked === "string" && linked ? linked : "order_none",
      sales_channel_id: store_id,
    },
  })
  const o = data?.[0]
  // The token must belong to an order of the key's own store (IR-W2-87 Low-1),
  // else it would skip this store's proof limits.
  return o &&
    o.id === linked &&
    o.sales_channel_id === store_id &&
    Number(o.display_id) === proof.display_id
    ? o.id
    : null
}

/**
 * The order of `store_id` with this display id and e-mail, or null. When a
 * reference was given, `token_order_id` (from `tokenOrder`) must be this
 * order. Every failure is the same null, so the caller answers one 404.
 */
export async function proveOrder(
  deps: Pick<ProofDeps, "query">,
  store_id: string,
  proof: OrderProof,
  token_order_id: string | null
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
  return token_order_id === order.id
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

/** Return states whose units are no longer available for another request. */
const CLOSED_WITHOUT_RETURN = new Set(["rejected", "cancelled"])

type Line = { order_line_id: string; quantity: number }

/**
 * Units still returnable per order line: ordered minus every return request
 * that is not rejected or cancelled (IR-W2-54 M2).
 */
export function remainingUnits(
  ordered: Line[],
  returns: { status: string; lines: Line[] }[]
): Map<string, number> {
  const left = new Map<string, number>()
  for (const l of ordered)
    left.set(l.order_line_id, (left.get(l.order_line_id) ?? 0) + l.quantity)
  for (const r of returns) {
    if (CLOSED_WITHOUT_RETURN.has(r.status)) continue
    for (const l of r.lines ?? [])
      if (left.has(l.order_line_id))
        left.set(
          l.order_line_id,
          (left.get(l.order_line_id) as number) - l.quantity
        )
  }
  return left
}

export type ReturnPlan =
  | { ok: true; lines: Line[] }
  | {
      ok: false
      code: "not_found" | "line_not_in_order" | "return_already_requested"
    }

/**
 * The lines to request: the given ones if every unit is still returnable,
 * else (no lines given) every unit still returnable.
 */
export function planReturn(
  ordered: Line[],
  returns: { status: string; lines: Line[] }[],
  requested: Line[] | undefined
): ReturnPlan {
  const left = remainingUnits(ordered, returns)
  if (!requested) {
    if (!ordered.some((l) => l.quantity > 0))
      return { ok: false, code: "not_found" }
    const lines = [...left]
      .filter(([, q]) => q > 0)
      .map(([order_line_id, quantity]) => ({ order_line_id, quantity }))
    return lines.length
      ? { ok: true, lines }
      : { ok: false, code: "return_already_requested" }
  }
  for (const l of requested) {
    const q = left.get(l.order_line_id)
    if (q === undefined) return { ok: false, code: "line_not_in_order" }
    const ordered_q = ordered
      .filter((o) => o.order_line_id === l.order_line_id)
      .reduce((n, o) => n + o.quantity, 0)
    // More than was ever ordered stays the workflow's quantity_exceeds_order.
    if (l.quantity <= ordered_q && l.quantity > q)
      return { ok: false, code: "return_already_requested" }
  }
  return { ok: true, lines: requested }
}

// ----- order lines (AG-016-02, partial returns) --------------------------------------

export type OrderLine = Line & { title: string; variant_title: string | null }
export type ReturnableLine = OrderLine & { returnable_quantity: number }

/**
 * The order's lines with the quantity still open for a return, counted by
 * `remainingUnits` (the same count `planReturn` uses), never below 0.
 */
export function returnableLines(
  items: OrderLine[],
  returns: { status: string; lines: Line[] }[]
): ReturnableLine[] {
  const left = remainingUnits(items, returns)
  return items.map((i) => ({
    ...i,
    returnable_quantity: Math.max(0, left.get(i.order_line_id) ?? 0),
  }))
}
