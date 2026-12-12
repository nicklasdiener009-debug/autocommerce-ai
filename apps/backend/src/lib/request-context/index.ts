import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"

/**
 * Request id (AG-015-10): every request gets one id, returned in the
 * X-Request-Id response header and added to every structured log line
 * (formatLog) written while that request is handled. An inbound id is kept
 * only if it looks like an identifier (so it can never carry a payload into
 * the logs); otherwise a new UUID is generated.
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

type Req = { headers: Record<string, unknown> }
type Res = { setHeader(name: string, value: string): unknown }

/** Express-style middleware; wired for every route in api/middlewares.ts. */
export function requestIdMiddleware(
  req: Req,
  res: Res,
  next: (err?: unknown) => void
): void {
  const id = resolveRequestId(req.headers[REQUEST_ID_HEADER])
  res.setHeader("X-Request-Id", id)
  runWithRequestId(id, () => next())
}
