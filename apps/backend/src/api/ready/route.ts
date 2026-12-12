import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { GOVERNANCE_PORT_KEY } from "../../lib/ops/governance-port"
import { formatLog } from "../../lib/log"
import { rateLimitRedis } from "../../lib/rate-limit/redis"

/**
 * GET /ready (AG-015-21): readiness, as opposed to Medusa's built in
 * `/health`, which only proves the process answers. Ready means Postgres
 * answers `select 1`, Redis answers PING (when REDIS_URL is set) and the
 * governance pause state can be read. Each check has a short timeout. The
 * body names only the check and `ok`/`fail`/`skipped`: never hosts, error
 * messages or whether anything is paused. Failures are logged by reason code.
 */
export { READY_PATH } from "./shared"
export const CHECK_TIMEOUT_MS = 1500

export type CheckResult = "ok" | "fail" | "skipped"

export type ReadyPorts = {
  database: () => Promise<unknown>
  /** Absent when Redis is not configured. */
  redis?: () => Promise<unknown>
  pauseState: () => Promise<unknown>
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms)
  })
  return Promise.race([p, t]).finally(() => clearTimeout(timer))
}

async function run(
  name: string,
  fn: (() => Promise<unknown>) | undefined,
  logger?: { warn?: (m: string) => void }
): Promise<CheckResult> {
  if (!fn) return "skipped"
  try {
    await withTimeout(Promise.resolve().then(fn), CHECK_TIMEOUT_MS)
    return "ok"
  } catch (e) {
    const reason = (e as Error)?.message === "timeout" ? "timeout" : "error"
    logger?.warn?.(formatLog("ready", "check.failed", { check: name, reason }))
    return "fail"
  }
}

export async function evaluateReady(
  ports: ReadyPorts,
  logger?: { warn?: (m: string) => void }
) {
  const [database, redis, pause_state] = await Promise.all([
    run("database", ports.database, logger),
    run("redis", ports.redis, logger),
    run("pause_state", ports.pauseState, logger),
  ])
  const checks = { database, redis, pause_state }
  const ready = Object.values(checks).every((c) => c !== "fail")
  return { ready, body: { status: ready ? "ready" : "not_ready", checks } }
}

/** Result reuse window: probes inside it get the last answer. */
export const RESULT_TTL_MS = 2000

type Evaluated = Awaited<ReturnType<typeof evaluateReady>>
let inflight: Promise<Evaluated> | null = null
let last: { at: number; value: Evaluated } | null = null

/**
 * Single flight plus a short cache: at most one evaluation runs at a time and
 * its answer is reused for RESULT_TTL_MS, so a burst of probes (or a hung
 * query) cannot pile up Postgres or Redis work.
 */
export function evaluateReadyShared(
  ports: ReadyPorts,
  logger?: { warn?: (m: string) => void },
  now: () => number = Date.now
): Promise<Evaluated> {
  if (last && now() - last.at < RESULT_TTL_MS) return Promise.resolve(last.value)
  if (!inflight) {
    inflight = evaluateReady(ports, logger)
      .then((value) => {
        last = { at: now(), value }
        return value
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

/** Test hook. */
export function resetReadyCache() {
  inflight = null
  last = null
}

/** Overridable in unit tests; the app reads through the container. */
export const portsOf = (req: MedusaRequest): ReadyPorts => {
  const scope = req.scope
  const redisUrl = process.env.REDIS_URL
  return {
    database: async () =>
      scope.resolve(ContainerRegistrationKeys.PG_CONNECTION).raw("select 1"),
    redis: redisUrl
      ? async () => {
          const c = (await rateLimitRedis(redisUrl)) as unknown as {
            ping: () => Promise<unknown>
          }
          const r = await c.ping()
          if (r !== "PONG") throw new Error("bad ping")
        }
      : undefined,
    pauseState: async () => {
      const gov = scope.resolve(GOVERNANCE_PORT_KEY) as {
        isPaused: (s: { action: string }) => Promise<boolean>
      }
      await gov.isPaused({ action: "ready_probe" })
    },
  }
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  let logger: { warn?: (m: string) => void } | undefined
  try {
    logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  } catch {
    logger = undefined
  }
  const { ready, body } = await evaluateReadyShared(portsOf(req), logger)
  res.setHeader("cache-control", "no-store")
  res.status(ready ? 200 : 503).json(body)
}
