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

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const max = Number(process.env.READY_QUEUE_MAX_WAITING)
  const result = await readiness(portsOf(req), {
    queueMaxWaiting: Number.isFinite(max) && max > 0 ? max : undefined,
  })
  res.setHeader("Cache-Control", "no-store")
  res.status(result.ready ? 200 : 503).json(result)
}
