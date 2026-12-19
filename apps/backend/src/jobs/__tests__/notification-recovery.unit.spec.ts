const failure = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  recordJobFailure: (...a: unknown[]) => failure(...a),
}))

import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import job, { config } from "../notification-recovery"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { AC_NOTIFICATIONS_MODULE } from "../../modules/notifications"
import {
  RECOVERY_PAGE,
  recoveryDeps,
} from "../../modules/notifications/recovery"

const paid = (id: string) => ({
  id,
  payment_collections: [
    {
      status: "completed",
      payments: [
        {
          provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
          captured_at: "2026-12-13T08:00:00Z",
        },
      ],
    },
  ],
})

function container(pages: any[][], rows: string[]) {
  const graph = jest.fn(async (q: any) => ({
    data: q.filters.created_at
      ? (pages[q.pagination.skip / RECOVERY_PAGE] ?? [])
      : [],
  }))
  const pg = { raw: jest.fn(async () => ({ rows: [] })) }
  const created: string[] = []
  const store = {
    listNotificationDispatches: jest.fn(async (f: any) =>
      rows
        .filter((r) => f.subject_id.includes(r))
        .map((subject_id) => ({ subject_id }))
    ),
    ensureDispatch: jest.fn(async (_t: string, s: string) => {
      created.push(s)
      return { id: `d_${s}`, created: true }
    }),
  }
  const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() }
  const c = {
    resolve: (k: string) =>
      k === ContainerRegistrationKeys.QUERY
        ? { graph }
        : k === ContainerRegistrationKeys.PG_CONNECTION
          ? pg
          : k === AC_NOTIFICATIONS_MODULE
            ? store
            : logger,
  } as never
  return { c, graph, pg, created, logger }
}

describe("notification recovery job (B140-05 G2)", () => {
  it("runs every 10 minutes", () =>
    expect(config).toEqual({
      name: "ac-notification-recovery",
      schedule: "*/10 * * * *",
    }))
  it("writes rows only for captured orders without one, across pages", async () => {
    const full = Array.from({ length: RECOVERY_PAGE }, (_, i) =>
      i === 0 ? paid("order_a") : { id: `order_x${i}`, payment_collections: [] }
    )
    const f = container([full, [paid("order_b"), paid("order_c")]], ["order_c"])
    await job(f.c)
    // 2 pages of placed orders + cancelled + shipped; 5 table sources
    expect(f.graph).toHaveBeenCalledTimes(4)
    expect(f.pg.raw).toHaveBeenCalledTimes(5)
    expect(f.created).toEqual(["order_a", "order_b"])
    expect(f.logger.error).not.toHaveBeenCalled()
  })
  it("records a job failure when its services cannot be resolved", async () => {
    const bad = {
      resolve: () => {
        throw new Error("no")
      },
    } as never
    await expect(job(bad)).resolves.toBeUndefined()
    expect(failure).toHaveBeenCalledWith(bad, "ac-notification-recovery")
  })
  it("recoveryDeps returns an empty set when nothing exists", async () => {
    const f = container([[]], [])
    const d = recoveryDeps(f.c)
    expect([
      ...(await d.existingSubjects("order-confirmation", ["order_z"])),
    ]).toEqual([])
  })
})
