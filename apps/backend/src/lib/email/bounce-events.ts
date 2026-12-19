import { createHmac, timingSafeEqual } from "node:crypto"
import type { SuppressionReason } from "../marketing-ops/types"

/**
 * Provider-agnostic bounce and complaint events (B115-01). A mail provider
 * (or a small adapter in front of it) posts JSON to /hooks/email-events,
 * signed with a shared secret. Pure logic: signature check and parsing; the
 * route does the writes.
 *
 * Body: {"events":[{"type":"bounce"|"complaint","bounce_type":"hard"|"soft",
 * "store_id":"...","address":"..."}]}. Hard bounces and complaints suppress;
 * soft bounces are ignored (the provider retries them).
 * Header: `x-ac-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.rawBody">`.
 */
export const EMAIL_EVENTS_SECRET_ENV = "AC_EMAIL_EVENTS_SECRET"
export const EMAIL_EVENTS_SECRET_MIN_LENGTH = 32
export const EMAIL_EVENTS_TOLERANCE_SECONDS = 300
export const EMAIL_EVENTS_MAX = 100

/** The configured secret, or null (fail closed) when missing or too short. */
export function emailEventsSecret(
  env: Record<string, string | undefined> = process.env
): string | null {
  const v = env[EMAIL_EVENTS_SECRET_ENV]
  return v && v.length >= EMAIL_EVENTS_SECRET_MIN_LENGTH ? v : null
}

export function signEmailEvents(
  secret: string,
  timestamp: number,
  rawBody: string
): string {
  const v1 = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex")
  return `t=${timestamp},v1=${v1}`
}

export function verifyEmailEvents(
  secret: string,
  header: unknown,
  rawBody: string,
  nowMs: number = Date.now()
): boolean {
  if (typeof header !== "string" || header.length > 300) return false
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header)
  if (!m) return false
  const t = Number(m[1])
  if (Math.abs(nowMs / 1000 - t) > EMAIL_EVENTS_TOLERANCE_SECONDS) return false
  const want = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest()
  const got = Buffer.from(m[2], "hex")
  return got.length === want.length && timingSafeEqual(got, want)
}

export type SuppressionEvent = {
  store_id: string
  address: string
  reason: Extract<SuppressionReason, "hard_bounce" | "complaint">
}

export type ParsedEvents =
  | { ok: true; events: SuppressionEvent[]; ignored: number }
  | { ok: false; code: "bad_payload" | "too_many" }

const STORE_ID = /^[A-Za-z0-9_-]{1,128}$/
const HARD = new Set(["hard", "permanent"])
const SOFT = new Set(["soft", "transient", "undetermined"])

/** Maps the provider's events; soft bounces and unknown types are ignored. */
export function parseEmailEvents(body: unknown): ParsedEvents {
  const list = (body as { events?: unknown } | null)?.events
  if (!Array.isArray(list) || list.length === 0)
    return { ok: false, code: "bad_payload" }
  if (list.length > EMAIL_EVENTS_MAX) return { ok: false, code: "too_many" }
  const events: SuppressionEvent[] = []
  let ignored = 0
  for (const raw of list) {
    const e = raw as Record<string, unknown> | null
    if (
      !e ||
      typeof e !== "object" ||
      typeof e.store_id !== "string" ||
      !STORE_ID.test(e.store_id) ||
      typeof e.address !== "string" ||
      e.address.length === 0 ||
      e.address.length > 320
    )
      return { ok: false, code: "bad_payload" }
    let reason: SuppressionEvent["reason"] | null = null
    if (e.type === "complaint") reason = "complaint"
    else if (e.type === "bounce") {
      const bt = typeof e.bounce_type === "string" ? e.bounce_type : ""
      if (HARD.has(bt)) reason = "hard_bounce"
      else if (!SOFT.has(bt)) return { ok: false, code: "bad_payload" }
    }
    if (!reason) {
      ignored++
      continue
    }
    events.push({ store_id: e.store_id, address: e.address, reason })
  }
  return { ok: true, events, ignored }
}
