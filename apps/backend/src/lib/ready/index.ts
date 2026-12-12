/**
 * Readiness (AG-015-10). Medusa's /health is liveness only. GET /ready says
 * whether this process can do useful work: Postgres answers, Redis answers,
 * and the event queue the worker drains is not backed up. It returns only
 * ok/fail per check (no hosts, versions or counts) because it is public.
 */
export type Check = "postgres" | "redis" | "queue"
export type CheckResult = "ok" | "fail" | "skipped"

export type ReadyPorts = {
  /** Resolves when `select 1` works. */
  postgres(): Promise<void>
  /** Resolves when Redis answers PING; null when REDIS_URL is not set. */
  redis: (() => Promise<void>) | null
  /** Jobs waiting in the event queue; only called when Redis is set. */
  queueWaiting: (() => Promise<number>) | null
}

export const READY_TIMEOUT_MS = 2000
/**
 * BullMQ wait list of the Medusa event-bus-redis queue. Read from
 * @medusajs/event-bus-redis 2.23.1 (dist/services/event-bus-redis.js): the
 * queue is `new Queue(queueName ?? "events-queue", { prefix: this.constructor.name })`
 * and the class is RedisEventBusService, so the key is `<prefix>:<queue>:wait`.
 * Not the default `bull:` prefix. Re-check when upgrading Medusa.
 */
export const QUEUE_WAIT_KEY = "RedisEventBusService:events-queue:wait"
export const DEFAULT_QUEUE_MAX_WAITING = 1000

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout
  const timeout = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error("timeout")), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(t))
}

async function run(
  fn: () => Promise<unknown>,
  ms: number
): Promise<CheckResult> {
  try {
    await withTimeout(fn(), ms)
    return "ok"
  } catch {
    return "fail"
  }
}

export async function readiness(
  ports: ReadyPorts,
  opts: { timeoutMs?: number; queueMaxWaiting?: number } = {}
): Promise<{ ready: boolean; checks: Record<Check, CheckResult> }> {
  const ms = opts.timeoutMs ?? READY_TIMEOUT_MS
  const max = opts.queueMaxWaiting ?? DEFAULT_QUEUE_MAX_WAITING
  const [postgres, redis, queue] = await Promise.all([
    run(() => ports.postgres(), ms),
    ports.redis
      ? run(ports.redis, ms)
      : Promise.resolve<CheckResult>("skipped"),
    ports.queueWaiting
      ? run(async () => {
          const n = await ports.queueWaiting!()
          if (n > max) throw new Error("backlog")
        }, ms)
      : Promise.resolve<CheckResult>("skipped"),
  ])
  const checks = { postgres, redis, queue }
  return { ready: Object.values(checks).every((c) => c !== "fail"), checks }
}
