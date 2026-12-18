import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  HEALTH_DEEP_HEADER,
  deepHealth,
  deepProbeAllowed,
  type DeepPorts,
} from "../../../lib/ready/deep"
import { redisPorts } from "../../../lib/ready/redis"

/**
 * GET /health/deep (B138-03c): 200 when Postgres, Redis (if configured),
 * migrations and Stripe config presence are fine, 503 otherwise. ok/fail
 * only, never calls Stripe. B156-07: needs the probe secret (header
 * x-ac-health-token = HEALTH_DEEP_TOKEN); without it, or with the token
 * unset, 404 like an unknown route, and no check runs.
 */
export const deepPortsOf = (req: MedusaRequest): DeepPorts => {
  const pg = () =>
    req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
      raw: (sql: string) => Promise<{ rows?: Record<string, unknown>[] }>
    }
  return {
    postgres: async () => {
      await pg().raw("select 1")
    },
    redis: redisPorts(process.env.REDIS_URL).redis,
    migrationTables: async () => {
      const found = await pg().raw(
        "select table_name from information_schema.tables where table_name like 'mikro_orm_migrations%'"
      )
      const names = (found.rows ?? []).map((r) => String(r.table_name))
      const out: { name: string; rows: number }[] = []
      for (const name of names) {
        // Names come from information_schema, quoted defensively.
        const c = await pg().raw(
          `select count(*)::int as n from "${name.replace(/"/g, '""')}"`
        )
        out.push({ name, rows: Number(c.rows?.[0]?.n ?? 0) })
      }
      return out
    },
  }
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (!deepProbeAllowed(req.get?.(HEALTH_DEEP_HEADER), process.env)) {
    res.status(404).json({ code: "not_found", message: "not found" })
    return
  }
  const result = await deepHealth(deepPortsOf(req), process.env)
  res.status(result.healthy ? 200 : 503).json(result)
}
