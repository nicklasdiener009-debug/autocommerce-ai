import type { AuthConfig, ConnectorContext } from "../contract"

/**
 * Request headers for a supplier's auth config. Secrets are resolved through
 * ctx.resolveSecret at call time and only ever live in this header object,
 * which the safe HTTP client never logs.
 */
export function authHeaders(ctx: ConnectorContext): Record<string, string> {
  const auth: AuthConfig = ctx.supplier.auth
  switch (auth.method) {
    case "none":
      return {}
    case "api_key_header":
      return { [auth.header]: ctx.resolveSecret(auth.secret_ref) }
    case "bearer":
      return { authorization: `Bearer ${ctx.resolveSecret(auth.secret_ref)}` }
    case "basic": {
      const user = ctx.resolveSecret(auth.username_ref)
      const pass = ctx.resolveSecret(auth.secret_ref)
      return {
        authorization: `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`,
      }
    }
  }
}
