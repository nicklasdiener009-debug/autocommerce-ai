/**
 * Deep health (B138-03c). /ready says "can this process work"; /health/deep
 * adds migration state and Stripe configuration presence. It never calls
 * Stripe and returns only ok/fail per check (the route is public).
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

async function run(fn: () => Promise<unknown>, ms: number): Promise<DeepResult> {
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
    ports.redis ? run(ports.redis, timeoutMs) : Promise.resolve<DeepResult>("skipped"),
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
