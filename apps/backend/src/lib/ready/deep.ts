import { timingSafeEqual } from "node:crypto"

/**
 * Deep health (B138-03c). /ready says "can this process work"; /health/deep
 * adds migration state and Stripe configuration presence. It never calls
 * Stripe and returns only ok/fail per check. Not public (B156-07): only a
 * probe that sends HEALTH_DEEP_TOKEN in `x-ac-health-token` gets an answer;
 * the public probes stay /health (Medusa, "OK") and /ready (up/down).
 */
export type DeepCheck = "postgres" | "redis" | "migrations" | "stripe_config"
export type DeepResult = "ok" | "fail" | "skipped"

export type DeepPorts = {
  postgres(): Promise<void>
  redis: (() => Promise<void>) | null
  /** Names of the migration tables found and whether each holds rows. */
  migrationTables(): Promise<{ name: string; rows: number }[]>
}

export const DEEP_TIMEOUT_MS = 2000

async function run(
  fn: () => Promise<unknown>,
  ms: number
): Promise<DeepResult> {
  let t: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, rej) => {
        t = setTimeout(() => rej(new Error("timeout")), ms)
      }),
    ])
    return "ok"
  } catch {
    return "fail"
  } finally {
    if (t) clearTimeout(t)
  }
}

/** True when a Stripe secret key is set (value is never read out or logged). */
export function stripeConfigured(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.STRIPE_SECRET_KEY?.trim())
}

export async function deepHealth(
  ports: DeepPorts,
  env: NodeJS.ProcessEnv,
  timeoutMs = DEEP_TIMEOUT_MS
): Promise<{ healthy: boolean; checks: Record<DeepCheck, DeepResult> }> {
  const [postgres, redis, migrations] = await Promise.all([
    run(() => ports.postgres(), timeoutMs),
    ports.redis
      ? run(ports.redis, timeoutMs)
      : Promise.resolve<DeepResult>("skipped"),
    run(async () => {
      const tables = await ports.migrationTables()
      // Current = every module migration table exists and has applied rows.
      if (!tables.length || tables.some((t) => t.rows < 1))
        throw new Error("pending")
    }, timeoutMs),
  ])
  const stripe_config: DeepResult = stripeConfigured(env) ? "ok" : "fail"
  const checks = { postgres, redis, migrations, stripe_config }
  return {
    healthy: Object.values(checks).every((c) => c !== "fail"),
    checks,
  }
}

export const HEALTH_DEEP_HEADER = "x-ac-health-token"
/** Same floor as the other secrets (scripts/ops/preflight.py MIN_SECRET_LEN). */
export const HEALTH_DEEP_TOKEN_MIN = 32

/**
 * True only when HEALTH_DEEP_TOKEN is set (32+ characters) and the given
 * header equals it (constant-time compare). Unset or short token: the deep
 * check is off for everyone.
 */
export function deepProbeAllowed(
  given: unknown,
  env: NodeJS.ProcessEnv
): boolean {
  const want = env.HEALTH_DEEP_TOKEN ?? ""
  if (want.length < HEALTH_DEEP_TOKEN_MIN || typeof given !== "string")
    return false
  const a = Buffer.from(want)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}
