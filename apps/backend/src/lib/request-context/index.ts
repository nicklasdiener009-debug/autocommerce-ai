import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"

/**
 * Request id (AG-015-10): every request gets one id, returned in the
 * X-Request-Id response header and added to every structured log line
 * (formatLog) written while that request is handled. An inbound id is kept
 * only if it looks like an identifier (so it can never carry a payload into
 * the logs); otherwise a new UUID is generated. B138-04: error bodies carry
 * it as `request_id` and owner exceptions opened during the request record
 * it in their evidence (docs/ops/logging.md).
 */
export const REQUEST_ID_HEADER = "x-request-id"
const INBOUND_ID = /^[A-Za-z0-9_.-]{8,64}$/

const store = new AsyncLocalStorage<{ requestId: string }>()

export function currentRequestId(): string | undefined {
  return store.getStore()?.requestId
}

export function resolveRequestId(inbound: unknown): string {
  const v = Array.isArray(inbound) ? inbound[0] : inbound
  return typeof v === "string" && INBOUND_ID.test(v) ? v : randomUUID()
}

export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return store.run({ requestId }, fn)
}

type Req = { headers: Record<string, unknown>; requestId?: string }
type Res = {
  setHeader(name: string, value: string): unknown
  statusCode?: number
  json?: (body: unknown) => unknown
}

/**
 * B138-04: an error body (status >= 400, a plain JSON object) carries the
 * request id as `request_id`, so a caller or the owner can quote it and an
 * agent can find every log line of that request. A body that already has a
 * `request_id`, a success body and a non-object body are left unchanged.
 */
export function withErrorRequestId(
  status: number | undefined,
  body: unknown,
  requestId: string
): unknown {
  if (
    typeof status !== "number" ||
    status < 400 ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.getPrototypeOf(body) !== Object.prototype ||
    (body as Record<string, unknown>).request_id !== undefined
  )
    return body
  return { ...(body as Record<string, unknown>), request_id: requestId }
}

/** Express-style middleware; wired for every route in api/middlewares.ts. */
export function requestIdMiddleware(
  req: Req,
  res: Res,
  next: (err?: unknown) => void
): void {
  const id = resolveRequestId(req.headers[REQUEST_ID_HEADER])
  res.setHeader("X-Request-Id", id)
  // Medusa's production access log (morgan JSON in @medusajs/framework
  // express-loader) and its audit log read `req.requestId`; morgan formats the
  // line when the response finishes, so setting it here is early enough.
  req.requestId = id
  if (typeof res.json === "function") {
    const json = res.json.bind(res)
    res.json = (body: unknown) =>
      json(withErrorRequestId(res.statusCode, body, id))
  }
  runWithRequestId(id, () => next())
}
