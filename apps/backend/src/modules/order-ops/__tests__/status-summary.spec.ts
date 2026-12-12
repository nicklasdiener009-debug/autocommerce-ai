import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { ORDER_OPS_STATUSES } from "../../../lib/order-ops/states"
import OrderOps from "../models/order-ops"
import OrderOpsJobLease from "../models/order-ops-job-lease"
import OrderOpsNotice from "../models/order-ops-notice"
import OrderOpsProcessedEvent from "../models/order-ops-processed-event"
import OrderOpsTransition from "../models/order-ops-transition"
import OrderOpsModuleService from "../service"

jest.setTimeout(120000)

const system = { type: "system" as const, id: "order_ops" }

/**
 * statusSummary against the real order_ops table: the SQL grouping per store,
 * zero-filled status rows, store isolation and soft-delete exclusion. The
 * route's `statuses` row list is derived from by_status exactly as below.
 */
moduleIntegrationTestRunner<OrderOpsModuleService>({
  moduleName: "order_ops",
  resolve: "./src/modules/order-ops",
  moduleModels: [
    OrderOps,
    OrderOpsTransition,
    OrderOpsProcessedEvent,
    OrderOpsNotice,
    OrderOpsJobLease,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    const ensure = (order_id: string, store_id: string) =>
      service.ensure({ order_id, store_id, actor: system })
    const advance = (order_id: string, store_id: string, path: any[]) =>
      service.transition({
        order_id,
        store_id,
        expected_from: "received",
        path,
        actor: system,
        reason_code: "test",
      })

    it("returns every status with zero for an empty store", async () => {
      const r = await service.statusSummary("sc_empty")
      expect(r.store_id).toBe("sc_empty")
      expect(r.total).toBe(0)
      expect(Object.keys(r.by_status)).toEqual([...ORDER_OPS_STATUSES])
      expect(Object.values(r.by_status).every((n) => n === 0)).toBe(true)
    })

    it("groups per status, isolates stores and ignores soft-deleted rows", async () => {
      await ensure("order_s1", "sc_a")
      await ensure("order_s2", "sc_a")
      await ensure("order_s3", "sc_a")
      await ensure("order_s4", "sc_a")
      await ensure("order_other", "sc_b")
      await advance("order_s3", "sc_a", ["payment_pending"])
      await advance("order_s4", "sc_a", ["payment_pending"])
      await advance("order_other", "sc_b", ["payment_pending"])
      await sql(
        `update "order_ops" set "deleted_at" = now() where "order_id" = ?`,
        ["order_s2"]
      )

      const a = await service.statusSummary("sc_a")
      expect(a.total).toBe(3)
      expect(a.by_status.received).toBe(1)
      expect(a.by_status.payment_pending).toBe(2)
      expect(Object.keys(a.by_status)).toEqual([...ORDER_OPS_STATUSES])
      expect(
        Object.entries(a.by_status).reduce((s, [, n]) => s + n, 0)
      ).toBe(a.total)

      // the route's statuses row list is the same data, one row per status
      const rows = Object.entries(a.by_status).map(([status, count]) => ({
        status,
        count,
      }))
      expect(rows).toHaveLength(ORDER_OPS_STATUSES.length)
      expect(rows.find((r) => r.status === "payment_pending")).toEqual({
        status: "payment_pending",
        count: 2,
      })

      const b = await service.statusSummary("sc_b")
      expect(b.total).toBe(1)
      expect(b.by_status.payment_pending).toBe(1)
      expect(b.by_status.received).toBe(0)
    })

    it("rejects an invalid store id", async () => {
      await expect(service.statusSummary("" as never)).rejects.toMatchObject({
        code: "invalid_request",
      })
    })
  },
})
