import { MedusaError } from "@medusajs/framework/utils"
import { createRequire } from "node:module"
import { join } from "node:path"
import { anonymiseIp } from "./index"

/**
 * Makes Medusa's HTTP access log (morgan, set up in the framework's
 * express-loader before any route) free of raw IP addresses and user agents
 * on EVERY path, including CORS and auth rejections (401), 404s and the
 * error handler, which a route middleware cannot reach.
 *
 * Morgan reads `req.ip`, the `user-agent` token and the `referrer` token
 * when the response ends. We change those three at the source, on the very
 * `express` and `morgan` modules the framework loads:
 *  - `express.request.ip` returns the /24 or /48 prefix of the real address;
 *  - the morgan `user-agent` token returns "redacted";
 *  - the morgan `referrer`/`referer` tokens return the origin only.
 * Rate limiting is unaffected: `clientIp` reads the socket and
 * X-Forwarded-For, never `req.ip` or the User-Agent header.
 * Called from medusa-config.ts, which loads before the HTTP server starts.
 */
const MARK = Symbol.for("ac.privacy.access-log")

type Morgan = {
  token: (name: string, fn: (req: any) => string | undefined) => unknown
}

export function refererOrigin(value: unknown): string {
  if (typeof value !== "string" || !value) {
    return "-"
  }
  try {
    const u = new URL(value)
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "-"
  } catch {
    return "-"
  }
}

export function installAccessLogPrivacy(
  resolveFrom: string = join(process.cwd(), "noop.js")
): boolean {
  const req = createRequire(resolveFrom)
  const framework = createRequire(req.resolve("@medusajs/framework"))
  const express = framework("express")
  const morgan = framework("morgan") as Morgan
  if ((express.request as any)[MARK]) {
    return false
  }
  const original = Object.getOwnPropertyDescriptor(express.request, "ip")
  if (!original?.get) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "log privacy: express request.ip getter not found"
    )
  }
  const realIp = original.get
  Object.defineProperty(express.request, "ip", {
    configurable: true,
    enumerable: true,
    get(this: unknown) {
      return anonymiseIp(realIp.call(this))
    },
  })
  morgan.token("user-agent", () => "redacted")
  const referrer = (r: { headers?: Record<string, unknown> }) =>
    refererOrigin(r.headers?.referer ?? r.headers?.referrer)
  morgan.token("referrer", referrer)
  morgan.token("referer", referrer)
  ;(express.request as any)[MARK] = true
  return true
}
