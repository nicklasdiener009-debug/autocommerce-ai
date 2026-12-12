import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { FinanceError } from "../../../../lib/finance/errors"
import { ENTRY_KINDS, ENTRY_STATUSES } from "../../../../lib/finance/types"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { FINANCE_LEDGER_MODULE } from "../../../../modules/finance-ledger"
import type FinanceLedgerModuleService from "../../../../modules/finance-ledger/service"
import { ROUTE_ID } from "../lifecycle/shared"

/**
 * Finance admin API (commerce-operations.md 4.7, D-041). Medusa
 * authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Every read and write is scoped by the `store_id` the
 * request names; a record of another store answers 404. Writes need a
 * signed-in admin user. This is not an accounting system.
 */
export const FINANCE_PATH = "/admin/ac/finance"

export const financeAdminRateLimit = rateLimit({
  name: "finance_admin_ip",
  limit: () => envInt("FINANCE_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ledger = (req: MedusaRequest) =>
  req.scope.resolve<FinanceLedgerModuleService>(FINANCE_LEDGER_MODULE)

export const id = z.string().regex(ROUTE_ID)
const key = z.string().regex(/^[A-Za-z0-9_:.\/-]{1,180}$/)
const isoDate = z.iso.datetime({ offset: true })
const minor = z
  .number()
  .int()
  .refine(Number.isSafeInteger, "must be a safe integer")
const currency = z.string().regex(/^[a-z]{3}$/)
const page = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

/**
 * The stored key of an admin write: `admin:<store_id>:<key>`. System writers
 * use their own prefixes (`<store_id>:<kind>:<source>:v1`), so an admin key
 * can never collide with one (SEC-0915-15). A repeat of the same admin
 * request maps to the same stored key.
 */
export const adminKey = (store_id: string, key: string) =>
  `admin:${store_id}:${key}`

export const storeQuery = z.strictObject({ store_id: id })

export const entriesQuery = z.strictObject({
  store_id: id,
  order_id: id.optional(),
  supplier_order_id: id.optional(),
  kind: z.enum(ENTRY_KINDS).optional(),
  status: z.enum(ENTRY_STATUSES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  ...page,
})

export const exportQuery = z.strictObject({
  store_id: id,
  from: isoDate.optional(),
  to: isoDate.optional(),
})

/** Admin writes: an adjustment or a correction only (brief AG-009-02 item 5). */
export const entryBody = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("adjustment"),
    store_id: id,
    order_id: id.optional(),
    supplier_order_id: id.optional(),
    amount_minor: minor,
    currency,
    status: z.enum(ENTRY_STATUSES),
    source_ref: key,
    idempotency_key: key,
    occurred_at: isoDate,
  }),
  z.strictObject({
    kind: z.literal("correction"),
    store_id: id,
    corrects_entry_id: id,
    amount_minor: minor,
    currency,
    source_ref: key,
    idempotency_key: key,
    occurred_at: isoDate,
  }),
])

export const reconciliationBody = z
  .strictObject({
    store_id: id,
    from: isoDate,
    to: isoDate,
    order_ids: z.array(id).max(100).optional(),
  })
  .refine((b) => Date.parse(b.from) < Date.parse(b.to), {
    message: "from must be before to",
    path: ["from"],
  })

/**
 * Ledger writes and reconciliation runs are a person's act: only an existing,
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
  res
    .status(403)
    .json({ code: "forbidden", message: "this needs a signed-in admin user" })
  return undefined
}

const STATUSES = new Set([400, 403, 404, 409])

/**
 * Coded errors to their status and `{code, message}`. Errors that crossed a
 * workflow boundary may lose their class, so a plain object with a known
 * status and a snake_case code is mapped too. Anything else goes to
 * Medusa's 500.
 */
export function sendError(res: MedusaResponse, e: unknown) {
  const x = e as { code?: unknown; status?: unknown; message?: unknown } | null
  if (
    e instanceof FinanceError ||
    (x &&
      typeof x.code === "string" &&
      /^[a-z][a-z0-9_]{1,63}$/.test(x.code) &&
      STATUSES.has(Number(x.status)))
  ) {
    res
      .status(Number(x!.status))
      .json({ code: x!.code, message: String(x!.message ?? "") })
    return
  }
  throw e
}
