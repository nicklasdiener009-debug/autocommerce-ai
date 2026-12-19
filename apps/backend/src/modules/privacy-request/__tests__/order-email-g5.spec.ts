import { Modules } from "@medusajs/framework/utils"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ANONYMISED_ORDER_EMAIL,
  anonymiseExpiredOrderEmails,
  type OrderEmailStore,
} from "../../../lib/retention/order-email"
import { fiscalCutoff } from "../../../lib/retention/policy"

jest.setTimeout(180000)

// The Order module's own data models, so the runner's ORM can run raw SQL.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path")
const orderModels = Object.values(
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(
    path.join(
      require.resolve("@medusajs/medusa/order"),
      "../../../../order/dist/models"
    )
  )
) as any[]

/**
 * B124-07 G5 against the real Medusa Order module and Postgres: the filter
 * operators the retention step relies on ($lt on created_at/updated_at, $ne
 * on email) select exactly the orders past the fiscal period, the update
 * keeps the order and its total, and a second run changes nothing.
 */
moduleIntegrationTestRunner<any>({
  moduleName: Modules.ORDER,
  resolve: "@medusajs/medusa/order",
  moduleModels: orderModels,
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, p: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, p) as Promise<any[]>
    let n = 0
    // Raw insert with fixed dates (created_at/updated_at are set by the ORM otherwise).
    const mk = async (email: string | null, at: string) => {
      const id = `order_g5_${++n}`
      await sql(
        `insert into "order" ("id", "region_id", "currency_code", "email", "status", "version", "created_at", "updated_at")
         values (?, null, 'eur', ?, 'completed', 1, ?, ?)`,
        [id, email, at, at]
      )
      return id
    }

    it("anonymises only orders before the cutoff, keeps them, and is idempotent", async () => {
      const old = await mk("old@example.test", "2025-06-01T00:00:00Z")
      const edge = await mk("edge@example.test", "2026-12-31T23:59:00Z")
      const kept = await mk("kept@example.test", "2027-01-01T00:00:00Z")
      const none = await mk(null, "2020-01-01T00:00:00Z")
      const before = fiscalCutoff(new Date("2034-03-01T02:50:00Z"), 7)
      const orders = service as OrderEmailStore
      expect(
        await anonymiseExpiredOrderEmails(orders, before, { dry: true })
      ).toEqual({ anonymised: 2 })
      expect(
        await anonymiseExpiredOrderEmails(orders, before, { batch: 1 })
      ).toEqual({ anonymised: 2 })
      const rows = await sql(
        `select "id", "email", "deleted_at" from "order" where "id" in (?)`,
        [[old, edge, kept, none]]
      )
      const by = Object.fromEntries(rows.map((r) => [r.id, r]))
      expect(by[old].email).toBe(ANONYMISED_ORDER_EMAIL)
      expect(by[edge].email).toBe(ANONYMISED_ORDER_EMAIL)
      expect(by[kept].email).toBe("kept@example.test")
      expect(by[none].email).toBeNull()
      expect(rows.every((r) => r.deleted_at === null)).toBe(true)
      const o = await service.retrieveOrder(old)
      expect(o.currency_code).toBe("eur")
      expect(await anonymiseExpiredOrderEmails(orders, before)).toEqual({
        anonymised: 0,
      })
    })
  },
})
