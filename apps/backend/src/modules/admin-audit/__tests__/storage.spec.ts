import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261212234728 } from "../migrations/Migration20261212234728"
import AdminAudit from "../models/admin-audit"
import type AdminAuditModuleService from "../service"

jest.setTimeout(120000)

moduleIntegrationTestRunner<AdminAuditModuleService>({
  moduleName: "admin_audit",
  resolve: "./src/modules/admin-audit",
  moduleModels: [AdminAudit],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string) => MikroOrmWrapper.forkManager().execute(q)
    const row = {
      actor_type: "user",
      actor_id: "user_1",
      method: "POST",
      route: "admin.ac.x",
      path_ids: "",
      store_id: null,
      status: 200,
      occurred_at: new Date("2026-12-01T10:00:00Z"),
    }
    const refused = async (q: string) => {
      await expect(sql(q)).rejects.toThrow(/admin_audit_insert_only/)
    }

    describe("admin_audit", () => {
      it("inserts rows and lists them", async () => {
        await service.createAdminAudits(row as any)
        const list = await service.listAdminAudits({ actor_id: "user_1" })
        expect(list).toHaveLength(1)
      })

      it("refuses UPDATE, DELETE and TRUNCATE at the database level", async () => {
        const m = new Migration20261212234728({} as never, {} as never)
        await m.up()
        for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
          /trigger|function/i.test(q)
        ))
          await sql(q)
        await service.createAdminAudits(row as any)
        await refused(`update "admin_audit" set status = 500`)
        await refused(`delete from "admin_audit"`)
        await refused(`truncate "admin_audit"`)
        expect(await service.listAdminAudits({})).toHaveLength(1)
      })
    })
  },
})
