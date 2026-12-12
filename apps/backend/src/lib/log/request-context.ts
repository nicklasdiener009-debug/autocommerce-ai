import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"

/**
 * Request id propagation (AG-015-21). One id per HTTP request, held in
 * AsyncLocalStorage so `formatLog` can add `request_id=<id>` to every line
 * logged while that request is handled, without each route passing it along.
 *
 * A client supplied `x-request-id` is accepted only if it is a short, plain
 * token; anything else is replaced by a fresh UUID, so a client cannot inject
 * misleading or oversized ids into the logs.
 */
const store = new AsyncLocalStorage<{ requestId: string }>()

/** 8 to 64 characters, letters, digits, `_` and `-` only. */
const ACCEPTED_ID = /^[A-Za-z0-9_-]{8,64}$/

export function sanitizeRequestId(incoming: unknown): string {
  const v = Array.isArray(incoming) ? incoming[0] : incoming
  return typeof v === "string" && ACCEPTED_ID.test(v) ? v : randomUUID()
}

export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return store.run({ requestId }, fn)
}

export function currentRequestId(): string | undefined {
  return store.getStore()?.requestId
}
