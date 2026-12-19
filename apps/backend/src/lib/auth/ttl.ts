/**
 * Lifetimes of admin credentials (B119-03, IR-W2-105), explicit instead of
 * Medusa's defaults (JWT 1 day, session cookie 10 hours). Bounded so a typo
 * can never make a credential live for weeks; an invalid value falls back
 * to the default.
 * - AUTH_JWT_TTL_HOURS: bearer tokens from /auth/user/emailpass (default 8).
 * - ADMIN_SESSION_TTL_HOURS: the admin dashboard's session cookie (default 8).
 */
const HOUR_MS = 3_600_000

function hours(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= 24 ? n : fallback
}

export function authTtlsFromEnv(
  env: Record<string, string | undefined> = process.env
): { jwtExpiresIn: string; sessionTtlMs: number } {
  return {
    jwtExpiresIn: `${hours(env.AUTH_JWT_TTL_HOURS, 8)}h`,
    sessionTtlMs: hours(env.ADMIN_SESSION_TTL_HOURS, 8) * HOUR_MS,
  }
}
