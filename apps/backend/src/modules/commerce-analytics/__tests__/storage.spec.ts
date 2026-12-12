import { MedusaService } from "@medusajs/framework/utils"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211155329 } from "../migrations/Migration20261211155329"
import MeasurementEntry from "../models/measurement-entry"
import MeasurementReport from "../models/measurement-report"
import MeasurementOrderRefund from "../models/measurement-order-refund"
import type CommerceAnalyticsModuleService from "../service"

jest.setTimeout(120000)

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

const WRITERS = [
  "createMeasurementEntries",
  "updateMeasurementEntries",
  "deleteMeasurementEntries",
  "softDeleteMeasurementEntries",
  "restoreMeasurementEntries",
  "createMeasurementReports",
  "updateMeasurementReports",
  "deleteMeasurementReports",
  "softDeleteMeasurementReports",
  "restoreMeasurementReports",
  "createMeasurementOrderRefunds",
  "updateMeasurementOrderRefunds",
  "deleteMeasurementOrderRefunds",
  "softDeleteMeasurementOrderRefunds",
  "restoreMeasurementOrderRefunds",
]

moduleIntegrationTestRunner<CommerceAnalyticsModuleService>({
  moduleName: "commerce_analytics",
  resolve: "./src/modules/commerce-analytics",
  moduleModels: [MeasurementEntry, MeasurementReport, MeasurementOrderRefund],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    const cost = (over: Record<string, unknown> = {}) =>
      service.addEntry({
        kind: "supplier_cost_minor",
        store_id: "store_1",
        order_id: "order_1",
        order_line_id: "line_1",
        value: "1000",
        source_note_code: "invoice",
        entered_by: "user_1",
        ...over,
      } as never)
    const refund = (line: string, value: string) =>
      cost({ kind: "refund_minor", order_line_id: line, value })
    const checked = (store_id: string, value: string) =>
      service.addEntry({
        kind: "refunds_checked_until",
        store_id,
        value,
        source_note_code: "stripe_dashboard",
        entered_by: "user_1",
      })
    const reportInput = (body: Record<string, unknown>, over = {}) => ({
      store_id: "store_1",
      market: "nl" as const,
      period_from: "2026-11-01",
      period_to: "2026-11-28",
      rule_version: "measurement-v1",
      body,
      ...over,
    })

    describe("commerce_analytics storage", () => {
      describe("disabled writers", () => {
        it.each(WRITERS)("%s throws write_forbidden", async (name) => {
          // The name must be a writer MedusaService really generates.
          const base = MedusaService({
            MeasurementEntry,
            MeasurementReport,
            MeasurementOrderRefund,
          })
          expect(typeof (base.prototype as any)[name]).toBe("function")
          const e = await failure((service as any)[name]({}))
          expect(e).toMatchObject({ code: "write_forbidden", status: 403 })
        })

        it("keeps reads available and changes nothing", async () => {
          await cost()
          await service.storeReport(reportInput({ a: 1 }))
          for (const name of WRITERS)
            await failure((service as any)[name]({ id: "x" }))
          expect(await service.listMeasurementEntries()).toHaveLength(1)
          expect(await service.listMeasurementReports()).toHaveLength(1)
        })
      })

      describe("entries", () => {
        it("addOrderRefund is idempotent and refuses a stale precondition (AG-008-06)", async () => {
          const line = (id: string, value: string) => ({
            kind: "refund_minor",
            store_id: "store_1",
            order_id: "order_1",
            order_line_id: id,
            value,
            source_note_code: "stripe_dashboard",
            entered_by: "user_1",
          })
          const req = (over: Record<string, unknown> = {}) =>
            ({
              store_id: "store_1",
              order_id: "order_1",
              gross_refund_minor: "250",
              expected_previous_gross_minor: "0",
              idempotency_key: "refund:order_1:a",
              source_note_code: "stripe_dashboard",
              entered_by: "user_1",
              entries: [line("line_a", "51"), line("line_b", "156")],
              ...over,
            }) as never
          const first = await service.addOrderRefund(req())
          expect(first.replayed).toBe(false)
          expect(first.entries).toHaveLength(2)
          // Replaying the same request writes nothing.
          const again = await service.addOrderRefund(req())
          expect(again).toMatchObject({ replayed: true, entries: [] })
          expect(again.refund.id).toBe(first.refund.id)
          const count = async () =>
            Number(
              (
                await sql(
                  `select count(*)::int as n from measurement_entry where order_id = 'order_1'`
                )
              )[0].n
            )
          expect(await count()).toBe(2)
          // The same key with another request is refused.
          expect(
            await failure(
              service.addOrderRefund(req({ gross_refund_minor: "100" }))
            )
          ).toMatchObject({ code: "idempotency_key_reused", status: 409 })
          // A late retry of an older request (it saw 0) cannot lower 2.50.
          expect(
            await failure(
              service.addOrderRefund(
                req({
                  gross_refund_minor: "100",
                  idempotency_key: "refund:order_1:old",
                  entries: [line("line_a", "20"), line("line_b", "63")],
                })
              )
            )
          ).toMatchObject({ code: "refund_precondition_failed", status: 409 })
          expect(await count()).toBe(2)
          // With the right previous total it is recorded.
          const next = await service.addOrderRefund(
            req({
              gross_refund_minor: "300",
              expected_previous_gross_minor: "250",
              idempotency_key: "refund:order_1:b",
              entries: [line("line_a", "62"), line("line_b", "186")],
            })
          )
          expect(next.refund.gross_refund_minor).toBe("300")
          expect(await count()).toBe(4)
          // Inputs are checked before anything is written.
          expect(
            await failure(
              service.addOrderRefund(
                req({
                  idempotency_key: "refund:order_1:c",
                  expected_previous_gross_minor: null,
                  entries: [line("line_a", "-1")],
                })
              )
            )
          ).toMatchObject({ code: "invalid_data" })
          expect(
            await failure(
              service.addOrderRefund(
                req({
                  idempotency_key: "refund:order_1:d",
                  expected_previous_gross_minor: null,
                  entries: [{ ...line("line_a", "1"), order_id: "order_2" }],
                })
              )
            )
          ).toMatchObject({ code: "invalid_data" })
          expect(
            await failure(service.addOrderRefund(req({ idempotency_key: "x" })))
          ).toMatchObject({ code: "invalid_data" })
          expect(await count()).toBe(4)
        })

        it("addEntries stores all entries in one transaction, or none", async () => {
          const rows = await service.addEntries([
            {
              kind: "refund_minor",
              store_id: "store_1",
              order_id: "order_1",
              order_line_id: "line_a",
              value: "51",
              source_note_code: "stripe_dashboard",
              entered_by: "user_1",
            },
            {
              kind: "refund_minor",
              store_id: "store_1",
              order_id: "order_1",
              order_line_id: "line_b",
              value: "156",
              source_note_code: "stripe_dashboard",
              entered_by: "user_1",
            },
          ] as never)
          expect(rows.map((r) => [r.order_line_id, r.value])).toEqual([
            ["line_a", "51"],
            ["line_b", "156"],
          ])
          expect(
            (
              await failure(
                service.addEntries([
                  {
                    kind: "refund_minor",
                    store_id: "store_1",
                    order_id: "order_1",
                    order_line_id: "line_c",
                    value: "1",
                    source_note_code: "stripe_dashboard",
                    entered_by: "user_1",
                  },
                  {
                    kind: "refund_minor",
                    store_id: "store_1",
                    order_id: "order_1",
                    order_line_id: "line_d",
                    value: "-1",
                    source_note_code: "stripe_dashboard",
                    entered_by: "user_1",
                  },
                ] as never)
              )
            ).code
          ).toBe("invalid_data")
          const [{ n }] = await sql(
            `select count(*)::int as n from measurement_entry where order_line_id in ('line_c', 'line_d')`
          )
          expect(n).toBe(0)
        })

        it("stores an entry", async () => {
          const e = await cost()
          expect(e).toMatchObject({
            kind: "supplier_cost_minor",
            store_id: "store_1",
            order_id: "order_1",
            order_line_id: "line_1",
            value: "1000",
            source_note_code: "invoice",
            entered_by: "user_1",
          })
          expect(e.id).toMatch(/^ment_/)
          expect(e.entered_at).toBeInstanceOf(Date)
        })

        it("stores a correction as a new row; entriesAsOf picks by time", async () => {
          const first = await cost({ value: "1000" })
          const fix = await cost({
            value: "900",
            source_note_code: "correction",
          })
          expect(fix.id).not.toBe(first.id)
          expect(fix.entered_at.getTime()).toBeGreaterThan(
            first.entered_at.getTime()
          )
          const asOf = (at: Date) =>
            service.entriesAsOf({
              kind: "supplier_cost_minor",
              store_id: "store_1",
              order_line_id: "line_1",
              at,
            })
          expect(await asOf(new Date(first.entered_at.getTime() - 1))).toEqual(
            []
          )
          expect((await asOf(first.entered_at)).map((r) => r.value)).toEqual([
            "1000",
          ])
          expect(
            (await asOf(new Date(fix.entered_at.getTime() - 1))).map(
              (r) => r.value
            )
          ).toEqual(["1000"])
          expect((await asOf(fix.entered_at)).map((r) => r.value)).toEqual([
            "900",
          ])
          expect(await service.listMeasurementEntries()).toHaveLength(2)
        })

        it("orders entries of the same millisecond by id", async () => {
          const at = "2026-12-01T10:00:00.000Z"
          for (const [id, value] of [
            ["ment_b", "2"],
            ["ment_a", "1"],
            ["ment_c", "3"],
          ])
            await sql(
              `insert into "measurement_entry" ("id", "kind", "store_id", "order_line_id", "value", "source_note_code", "entered_by", "entered_at")
               values (?, 'shipping_cost_minor', 'store_1', 'line_1', ?, 'invoice', 'user_1', ?)`,
              [id, value, at]
            )
          for (let i = 0; i < 3; i++) {
            const rows = await service.entriesAsOf({
              kind: "shipping_cost_minor",
              at: new Date(at),
            })
            expect(rows.map((r) => r.id)).toEqual(["ment_c"])
          }
        })

        it("keeps entered_at strictly rising per key under concurrency", async () => {
          const rows = await Promise.all(
            Array.from({ length: 8 }, (_, i) => cost({ value: String(i) }))
          )
          const times = rows.map((r) => r.entered_at.getTime()).sort()
          expect(new Set(times).size).toBe(8)
          const latest = await service.entriesAsOf({
            kind: "supplier_cost_minor",
            store_id: "store_1",
            order_line_id: "line_1",
            at: new Date(Date.now() + 60000),
          })
          expect(latest).toHaveLength(1)
          expect(latest[0].entered_at.getTime()).toBe(Math.max(...times))
        })

        it("returns the newest entry per key and narrows by store and line", async () => {
          await cost({ order_line_id: "line_1", value: "1" })
          await cost({ order_line_id: "line_2", value: "2" })
          await cost({ order_line_id: "line_2", value: "22" })
          await cost({
            store_id: "store_2",
            order_line_id: "line_9",
            value: "9",
          })
          await cost({ kind: "shipping_cost_minor", value: "500" })
          const at = new Date(Date.now() + 60000)
          const all = await service.entriesAsOf({
            kind: "supplier_cost_minor",
            at,
          })
          expect(
            all.map((r) => [r.store_id, r.order_line_id, r.value])
          ).toEqual([
            ["store_1", "line_1", "1"],
            ["store_1", "line_2", "22"],
            ["store_2", "line_9", "9"],
          ])
          const store1 = await service.entriesAsOf({
            kind: "supplier_cost_minor",
            store_id: "store_1",
            at,
          })
          expect(store1.map((r) => r.value)).toEqual(["1", "22"])
          const line2 = await service.entriesAsOf({
            kind: "supplier_cost_minor",
            order_line_id: "line_2",
            at: at.toISOString(),
          })
          expect(line2.map((r) => r.value)).toEqual(["22"])
        })

        // Acceptance 3: one test per refused case.
        it("refuses an invalid kind", async () => {
          expect(await failure(cost({ kind: "profit" }))).toMatchObject({
            code: "invalid_data",
            status: 400,
          })
        })
        it("refuses a negative value", async () => {
          expect(await failure(cost({ value: "-5" }))).toMatchObject({
            code: "invalid_data",
            status: 400,
          })
        })
        it("refuses a non-integer value", async () => {
          expect(await failure(cost({ value: "10.5" }))).toMatchObject({
            code: "invalid_data",
            status: 400,
          })
        })
        it("refuses a bad date", async () => {
          for (const day of ["2026-02-30", "2026-02-29", "2026-12-01T00:00Z"])
            expect(await failure(checked("store_1", day))).toMatchObject({
              code: "invalid_data",
              status: 400,
            })
        })
        it("refuses an unknown note code", async () => {
          expect(
            await failure(cost({ source_note_code: "email" }))
          ).toMatchObject({ code: "invalid_data", status: 400 })
        })
        it("refuses an empty entered_by", async () => {
          expect(await failure(cost({ entered_by: "" }))).toMatchObject({
            code: "invalid_data",
            status: 400,
          })
        })
        it("stores nothing for a refused entry", async () => {
          await failure(cost({ value: "-5" }))
          expect(await service.listMeasurementEntries()).toEqual([])
        })

        it("refuses an invalid entriesAsOf query", async () => {
          for (const q of [
            { kind: "profit", at: new Date() },
            { kind: "refund_minor", at: "later" },
            { kind: "refund_minor", at: new Date(), store_id: "a b" },
            null,
          ])
            expect(
              await failure(service.entriesAsOf(q as never))
            ).toMatchObject({ code: "invalid_data" })
        })
      })

      describe("refunds", () => {
        it("returns the newest refunds_checked_until date of a store", async () => {
          expect(await service.refundsCheckedUntil("store_1")).toBeNull()
          await checked("store_1", "2026-11-30")
          await checked("store_2", "2026-12-07")
          expect(await service.refundsCheckedUntil("store_1")).toBe(
            "2026-11-30"
          )
          // A correction may move the date back; the newest entry counts.
          await checked("store_1", "2026-11-23")
          expect(await service.refundsCheckedUntil("store_1")).toBe(
            "2026-11-23"
          )
          expect(await service.refundsCheckedUntil("store_2")).toBe(
            "2026-12-07"
          )
        })

        it("returns every refund entry of the given lines", async () => {
          const a1 = await refund("line_1", "300")
          const a2 = await refund("line_1", "0")
          const b = await refund("line_2", "150")
          await refund("line_3", "99")
          await cost({ order_line_id: "line_1", value: "1000" })
          const rows = await service.refundsForLines([
            "line_2",
            "line_1",
            "line_1",
            "line_404",
          ])
          expect(rows.map((r) => r.id)).toEqual([a1.id, a2.id, b.id])
          expect(rows.every((r) => r.kind === "refund_minor")).toBe(true)
          expect(await service.refundsForLines([])).toEqual([])
        })

        it("reads more lines than one query binds", async () => {
          await refund("line_1500", "10")
          const ids = Array.from({ length: 2500 }, (_, i) => `line_${i}`)
          const rows = await service.refundsForLines(ids)
          expect(rows.map((r) => r.order_line_id)).toEqual(["line_1500"])
        })

        it("refuses invalid IDs", async () => {
          expect(
            await failure(service.refundsCheckedUntil("" as never))
          ).toMatchObject({ code: "invalid_data" })
          expect(
            await failure(service.refundsForLines(["ok", "not ok"]))
          ).toMatchObject({ code: "invalid_data" })
          expect(
            await failure(service.refundsForLines("line_1" as never))
          ).toMatchObject({ code: "invalid_data" })
        })
      })

      describe("reports", () => {
        it("stores a clean body and reads it back unchanged", async () => {
          const body = {
            rule_version: "measurement-v1",
            products: [
              {
                product_id: "prod_1",
                revenue: "123456",
                contribution_total: null,
                reasons: ["refunds_not_checked"],
                nested: { deep: [1, 2, { ok: true }] },
              },
            ],
            not_included: ["returns", "advertising"],
            test_data: true,
          }
          const stored = await service.storeReport(reportInput(body))
          expect(stored.id).toMatch(/^mrep_/)
          expect(stored.body).toEqual(body)
          const read = await service.getReport(stored.id)
          expect(read).toEqual(stored)
          expect(read.body).toEqual(body)
          expect(read.period_from.toISOString()).toBe(
            "2026-11-01T00:00:00.000Z"
          )
          expect(read.generated_at).toBeInstanceOf(Date)
        })

        it.each([
          ["order_id", { order_id: "o" }],
          ["cart_id", { a: { cart_id: "c" } }],
          ["customer_id", { rows: [{ customer_id: "c" }] }],
          ["email", { a: [[{ b: { email: "x" } }]] }],
          ["line_id", { lines: [{ line_id: "l" }] }],
          ["orderId", { orderId: "o" }],
          ["order-id", { a: { "order-id": "o" } }],
          ['"customer_id "', { "customer_id ": "c" }],
          ["orderLineId in a nested array", { a: [[{ orderLineId: "l" }]] }],
          ["an order ID value", { note: "ord_01JABC" }],
          ["a cart ID value", { a: [{ b: ["cart_01JABCDEF"] }] }],
          ["a customer ID value", { who: "cus_01JABCDEF" }],
          ["a line ID value", { x: "ordli_01JABCDEF" }],
          ["an email value", { a: { b: "someone@example.test" } }],
        ])("refuses a body with %s at any depth", async (_key, body) => {
          expect(
            await failure(service.storeReport(reportInput(body)))
          ).toMatchObject({ code: "report_contains_identifier", status: 400 })
          expect(await service.listMeasurementReports()).toEqual([])
        })

        it("refuses other invalid reports with invalid_data", async () => {
          expect(
            await failure(
              service.storeReport(reportInput({}, { market: "fr" }) as never)
            )
          ).toMatchObject({ code: "invalid_data", status: 400 })
        })

        it("lists reports newest first, filtered by store and market", async () => {
          const r1 = await service.storeReport(reportInput({ n: 1 }))
          const r2 = await service.storeReport(
            reportInput({ n: 2 }, { market: "de" })
          )
          const r3 = await service.storeReport(reportInput({ n: 3 }))
          await service.storeReport(
            reportInput({ n: 4 }, { store_id: "store_2" })
          )
          expect(
            (
              await service.listReports({ store_id: "store_1", market: "nl" })
            ).map((r) => r.id)
          ).toEqual([r3.id, r1.id])
          expect(
            (await service.listReports({ store_id: "store_1" })).map(
              (r) => r.id
            )
          ).toEqual([r3.id, r2.id, r1.id])
          expect(await service.listReports()).toHaveLength(4)
          const all = await service.listReports()
          expect(
            (await service.listReports({}, { limit: 1, offset: 1 })).map(
              (r) => r.id
            )
          ).toEqual([all[1].id])
          expect(
            await failure(service.listReports({ market: "fr" as never }))
          ).toMatchObject({ code: "invalid_data" })
        })

        it("answers report_not_found for an unknown ID", async () => {
          expect(await failure(service.getReport("mrep_404"))).toMatchObject({
            code: "report_not_found",
            status: 404,
          })
        })
      })

      describe("migration", () => {
        const run = async (queries: string[]) => {
          for (const q of queries) await sql(q)
        }
        const tables = async () =>
          (
            await sql(
              `select table_name from information_schema.tables where table_schema = 'public' order by 1`
            )
          ).map((r: any) => r.table_name)
        const queries = async (dir: "up" | "down") => {
          const m = new Migration20261211155329({} as never, {} as never)
          await m[dir]()
          return m.getQueries() as unknown as string[]
        }

        it("drops only the two new tables and creates them again", async () => {
          await sql(`create table "unrelated_table" ("id" text primary key)`)
          const before = await tables()
          expect(before).toEqual(
            expect.arrayContaining([
              "measurement_entry",
              "measurement_report",
              "unrelated_table",
            ])
          )
          const down = await queries("down")
          expect(down).toHaveLength(2)
          await run(down)
          expect(await tables()).toEqual(
            before.filter(
              (t: string) =>
                t !== "measurement_entry" && t !== "measurement_report"
            )
          )
          await run(await queries("up"))
          expect(await tables()).toEqual(before)
          const idx = (
            await sql(
              `select indexname from pg_indexes where schemaname = 'public' and tablename like 'measurement_%'`
            )
          ).map((r: any) => r.indexname)
          for (const name of [
            "IDX_measurement_entry_kind_store_id_order_line_id_entered_at",
            "IDX_measurement_entry_order_line_id_kind",
            "IDX_measurement_report_store_id_market_generated_at",
          ])
            expect(idx).toContain(name)
          await sql(`drop table "unrelated_table"`)
        })
      })
    })
  },
})
