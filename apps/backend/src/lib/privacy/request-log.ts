import { anonymiseIp } from "./index"

type Req = {
  ip?: string
  headers?: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string | null } | null
}

/**
 * Medusa's production access log (morgan in express-loader.js) writes
 * `req.ip` as `client_ip` and the User-Agent header as `user_agent` when the
 * response ends. This middleware replaces both for the rest of the request:
 * `req.ip` becomes the /24 or /48 prefix and the user agent is blanked.
 * Rate limiting is unaffected: it reads the socket and X-Forwarded-For
 * through `clientIpKey`, never `req.ip` or the User-Agent.
 */
export function anonymiseRequestLog(
  req: Req,
  _res: unknown,
  next: () => void
): void {
  const prefix = anonymiseIp(req.ip ?? req.socket?.remoteAddress)
  Object.defineProperty(req, "ip", {
    value: prefix,
    configurable: true,
    writable: true,
  })
  if (req.headers && req.headers["user-agent"] !== undefined) {
    req.headers["user-agent"] = "redacted"
  }
  next()
}
