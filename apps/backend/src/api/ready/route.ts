import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { readiness, type ReadyPorts } from "../../lib/ready"
import { redisPorts } from "../../lib/ready/redis"

/**
 * GET /ready (AG-015-10): 200 when Postgres, Redis and the event queue are
 * healthy, 503 otherwise. Public, so the body holds only ok/fail per check.
 */

/** Overridable in unit tests; the app reads through the container. */
export const portsOf = (req: MedusaRequest): ReadyPorts => ({
  postgres: async () => {
    const pg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
      raw: (sql: string) => Promise<unknown>
    }
    await pg.raw("select 1")
  },
  ...redisPorts(process.env.REDIS_URL),
})

type Result = Awaited<ReturnType<typeof readiness>>

/** Result reuse window: probes inside it get the last answer (AG-015-21). */
export const RESULT_TTL_MS = 2000
let inflight: Promise<Result> | null = null
let last: { at: number; value: Result } | null = null

/**
 * Single flight plus a short cache (AG-015-21): at most one evaluation runs at
 * a time and its answer is reused for RESULT_TTL_MS, so a burst of probes (or
 * a hung query) cannot pile up Postgres or Redis work.
 */
export function readinessShared(
  run: () => Promise<Result>,
  now: () => number = Date.now
): Promise<Result> {
  if (last && now() - last.at < RESULT_TTL_MS)
    return Promise.resolve(last.value)
  if (!inflight) {
    inflight = run()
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

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const max = Number(process.env.READY_QUEUE_MAX_WAITING)
  const result = await readinessShared(() =>
    readiness(portsOf(req), {
      queueMaxWaiting: Number.isFinite(max) && max > 0 ? max : undefined,
    })
  )
  res.setHeader("Cache-Control", "no-store")
  res.status(result.ready ? 200 : 503).json(result)
}
