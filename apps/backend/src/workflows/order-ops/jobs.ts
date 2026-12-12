import { randomBytes } from "node:crypto"
import { settle } from "../supplier-orders/steps"
import { orderOpsDeps, type OrderOpsDeps } from "./deps"
import { runOrderOpsSweep } from "./flows"
import { runSupplierOrderSweep } from "./supplier-sweep"

/**
 * Entry points of the two scheduled jobs (src/jobs). Each run takes a
 * cross-process job lease first, so two workers never run the same sweep at
 * the same time; row-level leases keep even overlapping runs safe. A run
 * never throws: failures are logged by error name only.
 */
type Resolver = { resolve: (key: string) => unknown }

export const JOB_TTL_MS = 5 * 60_000

async function withJobLease<T>(
  deps: OrderOpsDeps,
  name: string,
  run: () => Promise<T>
): Promise<T | "locked" | "failed"> {
  const owner = `${name}_${randomBytes(6).toString("hex")}`
  let held = false
  try {
    held = await deps.store.acquireJobLease({ name, owner, ttl_ms: JOB_TTL_MS })
    if (!held) return "locked"
    return await run()
  } catch (e) {
    deps.log("warn", `${name}.failed`, {
      error: e instanceof Error ? e.name : "unknown",
    })
    return "failed"
  } finally {
    if (held)
      await deps.store.releaseJobLease({ name, owner }).catch(() => undefined)
  }
}

export async function orderOpsSweepJob(container: Resolver, limit = 25) {
  const deps = orderOpsDeps(container)
  const r = await withJobLease(deps, "order_ops_sweep", () =>
    runOrderOpsSweep(deps, { limit })
  )
  if (typeof r === "object") deps.log("info", "order_ops_sweep.done", r)
  return r
}

export async function supplierOrderSweepJob(container: Resolver, limit = 50) {
  const deps = orderOpsDeps(container)
  const r = await withJobLease(deps, "supplier_order_sweep", () =>
    runSupplierOrderSweep(deps, { limit, emit: (x) => settle(container, x) })
  )
  if (typeof r === "object") deps.log("info", "supplier_order_sweep.done", r)
  return r
}
