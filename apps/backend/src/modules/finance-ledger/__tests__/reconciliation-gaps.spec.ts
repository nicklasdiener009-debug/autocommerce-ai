import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211164431 } from "../migrations/Migration20261211164431"
import FinancialEntry from "../models/financial-entry"
import ReconciliationDiscrepancy from "../models/reconciliation-discrepancy"
import ReconciliationRun from "../models/reconciliation-run"
import { EXPORT_MAX_ROWS, RECON_MAX_ORDERS } from "../service"
import type FinanceLedgerModuleService from "../service"

jest.setTimeout(120000)

/**
 * Gap tests for the finance ledger (AG-009-06): kinds that had no database
 * test (chargeback, supplier shipping/refund, payment fee), the supplier-cost
 * reconciliation against real rows, entries that must not take part, filters
 * and bounds of the readers, and repeated or duplicated reconciliation input.
 */
const T = "2026-12-01T10:00:00.000Z"
const PERIOD = { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }
const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

moduleIntegrationTestRunner<FinanceLedgerModuleService>({
  moduleName: "finance_ledger",
  resolve: "./src/modules/finance-ledger",
  moduleModels: [FinancialEntry, ReconciliationRun, ReconciliationDiscrepancy],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    let n = 0
    const entry = (over: Record<string, unknown> = {}) => {
      n += 1
      return {
        store_id: "sc_a",
        order_id: "order_1",
        kind: "customer_capture_ref" as const,
        amount_minor: 1000,
        currency: "eur",
        status: "confirmed" as const,
        source: "simulation" as const,
        source_ref: `ref_${n}`,
        idempotency_key: `k_${n}`,
        occurred_at: T,
        recorded_by: "system_test",
        ...over,
      } as any
    }
    const run = (orders: any[], store_id = "sc_a") =>
      service.runReconciliation({
        store_id,
        ...PERIOD,
        started_at: T,
        created_by: "user_1",
        orders,
      })
    const facts = (over: Record<string, unknown> = {}) => ({
      order_id: "order_1",
      currency: "eur",
      captured_minor: 1000,
      refunds: [] as { refund_id: string; amount_minor: number }[],
      ...over,
    })

    describe("entry kinds", () => {
      it("stores chargebacks, fees and supplier money with their direction", async () => {
        const kinds: [string, number][] = [
          ["chargeback", -1500],
          ["payment_fee", -35],
          ["supplier_cost", -700],
          ["supplier_shipping", -300],
          ["supplier_refund", 250],
        ]
        for (const [kind, amount_minor] of kinds) {
          const r = await service.record(
            entry({
              kind,
              amount_minor,
              status: "confirmed",
              supplier_order_id: "so_1",
            })
          )
          expect(r.created).toBe(true)
          expect(r.entry).toMatchObject({ kind, amount_minor })
        }
        // Wrong direction is refused before it reaches the table.
        for (const [kind, amount_minor] of [
          ["chargeback", 1500],
          ["payment_fee", 35],
          ["supplier_refund", -250],
        ] as [string, number][]) {
          expect(
            (await failure(service.record(entry({ kind, amount_minor })))).code
          ).toBe("invalid_direction")
        }
        const totals = await service.orderTotals("sc_a", "order_1")
        expect(totals).toHaveLength(1)
        expect(totals[0].confirmed).toMatchObject({
          chargeback: -1500,
          payment_fee: -35,
          supplier_cost: -700,
          supplier_shipping: -300,
          supplier_refund: 250,
        })
      })

      it("refuses a correction through record() and an unknown kind or status", async () => {
        expect(
          (await failure(service.record(entry({ kind: "correction" })))).code
        ).toBe("invalid_request")
        expect(
          (await failure(service.record(entry({ kind: "tip" })))).code
        ).toBe("invalid_request")
        expect(
          (await failure(service.record(entry({ status: "done" })))).code
        ).toBe("invalid_request")
      })

      it("a chargeback does not change what Medusa captured or refunded", async () => {
        await service.record(entry({ idempotency_key: "cap" }))
        await service.record(
          entry({
            kind: "chargeback",
            amount_minor: -1000,
            idempotency_key: "cb",
            source: "stripe",
          })
        )
        const { discrepancies } = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: null },
        ])
        expect(discrepancies).toEqual([])
      })
    })

    describe("supplier cost reconciliation", () => {
      const so = [{ supplier_order_id: "so_1", currency: "eur" }]
      const cost = (over: Record<string, unknown> = {}) =>
        entry({
          kind: "supplier_cost",
          amount_minor: -700,
          supplier_order_id: "so_1",
          ...over,
        })

      it("runs the check when every order has a supplier source", async () => {
        await service.record(entry())
        await service.record(cost())
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
        ])
        expect(r.discrepancies).toEqual([])
        expect(r.run.summary).toMatchObject({
          supplier_cost_check: "run",
          discrepancies: 0,
        })
      })

      it("reports a missing cost, and a cost only counted when confirmed", async () => {
        await service.record(entry())
        // An estimated cost is ignored by design: the confirmed one is missing.
        await service.record(cost({ status: "estimated" }))
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
        ])
        expect(r.discrepancies.map((d) => d.code)).toEqual([
          "supplier_cost_missing",
        ])
        expect(r.discrepancies[0]).toMatchObject({
          ref: "so_1",
          expected_minor: null,
          actual_minor: 0,
          currency: "eur",
        })
      })

      it("a progressed cost (estimated -> confirmed) satisfies the check", async () => {
        await service.record(entry())
        const first = await service.record(cost({ status: "estimated" }))
        await service.progress({
          store_id: "sc_a",
          entry_id: first.entry.id,
          status: "confirmed",
          amount_minor: -720,
          source: "admin",
          source_ref: "invoice_1",
          idempotency_key: "prog_1",
          occurred_at: T,
          recorded_by: "user_1",
        })
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
        ])
        expect(r.discrepancies).toEqual([])
      })

      it("a confirmed cost corrected to zero no longer counts", async () => {
        await service.record(entry())
        const c = await service.record(cost())
        await service.correct({
          store_id: "sc_a",
          corrects_entry_id: c.entry.id,
          amount_minor: 700,
          currency: "eur",
          source: "admin",
          source_ref: "fix_1",
          idempotency_key: "zero_1",
          occurred_at: T,
          recorded_by: "user_1",
        })
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
        ])
        expect(r.discrepancies.map((d) => d.code)).toEqual([
          "supplier_cost_missing",
        ])
      })

      it("reports a cost in the wrong currency and keeps checking the other orders", async () => {
        await service.record(entry())
        await service.record(cost({ currency: "usd" }))
        await service.record(
          entry({ order_id: "order_2", idempotency_key: "cap_2" })
        )
        await service.record(
          cost({
            order_id: "order_2",
            supplier_order_id: "so_2",
            idempotency_key: "cost_2",
          })
        )
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
          {
            order_id: "order_2",
            facts: facts({ order_id: "order_2" }),
            supplier_orders: [{ supplier_order_id: "so_2", currency: "eur" }],
          },
        ])
        expect(r.discrepancies.map((d) => [d.order_id, d.code])).toEqual([
          ["order_1", "supplier_cost_currency_mismatch"],
        ])
        expect(r.discrepancies[0]).toMatchObject({
          currency: "usd",
          actual_minor: -700,
        })
        expect(r.discrepancies[0].details).toMatchObject({
          supplier_order_currency: "eur",
        })
      })

      it("does not count a cost entered for another supplier order or another store", async () => {
        await service.record(entry())
        await service.record(cost({ supplier_order_id: "so_other" }))
        await service.record(
          cost({ store_id: "sc_b", idempotency_key: "other_store" })
        )
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: so },
        ])
        expect(r.discrepancies.map((d) => d.code)).toEqual([
          "supplier_cost_missing",
        ])
      })

      it("an order with an empty supplier list checks nothing but counts as run", async () => {
        const r = await run([
          {
            order_id: "order_1",
            facts: null,
            facts_reason: "no_payments",
            supplier_orders: [],
          },
        ])
        expect(r.discrepancies).toEqual([])
        expect(r.run.summary).toMatchObject({ supplier_cost_check: "run" })
      })
    })

    describe("customer money reconciliation against real rows", () => {
      it("ignores estimated and pending references", async () => {
        await service.record(entry({ idempotency_key: "cap" }))
        await service.record(
          entry({
            amount_minor: 4000,
            status: "estimated",
            idempotency_key: "cap_est",
          })
        )
        await service.record(
          entry({
            amount_minor: 5000,
            status: "pending",
            idempotency_key: "cap_pend",
          })
        )
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: null },
        ])
        expect(r.discrepancies).toEqual([])
      })

      it("uses the net of a corrected capture reference", async () => {
        const c = await service.record(entry({ idempotency_key: "cap" }))
        await service.correct({
          store_id: "sc_a",
          corrects_entry_id: c.entry.id,
          amount_minor: -200,
          currency: "eur",
          source: "admin",
          source_ref: "fix_1",
          idempotency_key: "fix_1",
          occurred_at: T,
          recorded_by: "user_1",
        })
        const ok = await run([
          {
            order_id: "order_1",
            facts: facts({ captured_minor: 800 }),
            supplier_orders: null,
          },
        ])
        expect(ok.discrepancies).toEqual([])
        const bad = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: null },
        ])
        expect(bad.discrepancies).toMatchObject([
          {
            code: "capture_ref_mismatch",
            expected_minor: 1000,
            actual_minor: 800,
          },
        ])
      })

      it("matches refund references by Medusa refund id, in total", async () => {
        await service.record(entry({ idempotency_key: "cap" }))
        await service.record(
          entry({
            kind: "customer_refund_ref",
            amount_minor: -300,
            source_ref: "refund_1",
            idempotency_key: "rf1",
          })
        )
        await service.record(
          entry({
            kind: "customer_refund_ref",
            amount_minor: -100,
            source_ref: "refund_2",
            idempotency_key: "rf2",
          })
        )
        const r = await run([
          {
            order_id: "order_1",
            facts: facts({
              refunds: [
                { refund_id: "refund_1", amount_minor: 300 },
                { refund_id: "refund_2", amount_minor: 150 },
                { refund_id: "refund_3", amount_minor: 50 },
              ],
            }),
            supplier_orders: null,
          },
        ])
        expect(
          r.discrepancies.map((d) => [
            d.code,
            d.ref,
            d.expected_minor,
            d.actual_minor,
          ])
        ).toEqual([
          ["refund_ref_mismatch", "refund_2", 150, 100],
          ["refund_ref_missing", "refund_3", 50, 0],
        ])
      })

      it("flags a refund reference in a different currency than Medusa", async () => {
        await service.record(entry({ idempotency_key: "cap" }))
        await service.record(
          entry({
            kind: "customer_refund_ref",
            amount_minor: -300,
            currency: "usd",
            source_ref: "refund_1",
            idempotency_key: "rf1",
          })
        )
        const r = await run([
          {
            order_id: "order_1",
            facts: facts({
              refunds: [{ refund_id: "refund_1", amount_minor: 300 }],
            }),
            supplier_orders: null,
          },
        ])
        const codes = r.discrepancies.map((d) => d.code)
        expect(codes).toContain("customer_currency_mismatch")
        expect(codes).toContain("refund_ref_missing")
      })

      it("a repeated run gives the same dedupe keys; a long reference is hashed", async () => {
        const store = "sc_" + "s".repeat(120)
        await service.record(entry({ store_id: store, idempotency_key: "cap" }))
        await service.record(
          entry({
            store_id: store,
            kind: "customer_refund_ref",
            amount_minor: -10,
            source_ref: "r".repeat(190),
            idempotency_key: "rf_long",
          })
        )
        const orders = [
          { order_id: "order_1", facts: facts(), supplier_orders: null },
        ]
        const a = await run(orders, store)
        const b = await run(orders, store)
        expect(a.run.id).not.toBe(b.run.id)
        expect(a.discrepancies.map((d) => d.dedupe_key)).toEqual(
          b.discrepancies.map((d) => d.dedupe_key)
        )
        const unmatched = a.discrepancies.find(
          (d) => d.code === "refund_ref_unmatched"
        )!
        expect(unmatched.dedupe_key).toMatch(/^recon-v1:sha256:[0-9a-f]{64}$/)
        expect(unmatched.dedupe_key.length).toBeLessThanOrEqual(300)
      })

      it("refuses an order listed twice instead of dropping it", async () => {
        await service.record(entry({ amount_minor: 900 }))
        const o = {
          order_id: "order_1",
          facts: facts(),
          supplier_orders: null,
        }
        const e = await failure(run([o, { ...o }]))
        expect(e).toMatchObject({ code: "invalid_request", status: 400 })
        expect(
          (await sql(`select count(*)::int as n from reconciliation_run`))[0].n
        ).toBe(0)
      })

      it("only reads the entries of the run's store", async () => {
        await service.record(
          entry({ store_id: "sc_b", amount_minor: 999, idempotency_key: "b1" })
        )
        const r = await run([
          { order_id: "order_1", facts: facts(), supplier_orders: null },
        ])
        expect(r.discrepancies.map((d) => d.code)).toEqual([
          "capture_ref_mismatch",
        ])
        expect(r.discrepancies[0].actual_minor).toBe(0)
        expect(r.run.summary).toMatchObject({ entries: 0 })
      })

      it("a stored run and its discrepancies cannot be changed or deleted (migration triggers)", async () => {
        const m = new Migration20261211164431({} as never, {} as never)
        await m.up()
        try {
          for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
            /trigger|function/i.test(q)
          ))
            await sql(q)
          await service.record(entry({ amount_minor: 900 }))
          const r = await run([
            { order_id: "order_1", facts: facts(), supplier_orders: null },
          ])
          expect(r.discrepancies).toHaveLength(1)
          for (const q of [
            [
              `update "reconciliation_run" set "created_by" = 'x' where "id" = ?`,
              r.run.id,
            ],
            [`delete from "reconciliation_run" where "id" = ?`, r.run.id],
            [
              `update "reconciliation_discrepancy" set "code" = 'x' where "id" = ?`,
              r.discrepancies[0].id,
            ],
            [
              `delete from "reconciliation_discrepancy" where "id" = ?`,
              r.discrepancies[0].id,
            ],
          ])
            await expect(sql(q[0], [q[1]])).rejects.toThrow(
              /finance_ledger_insert_only/
            )
          await expect(
            sql(`truncate reconciliation_run cascade`)
          ).rejects.toThrow(/finance_ledger_insert_only/)
        } finally {
          for (const t of [
            "financial_entry",
            "reconciliation_run",
            "reconciliation_discrepancy",
          ]) {
            await sql(`drop trigger if exists ${t}_insert_only on ${t}`)
            await sql(`drop trigger if exists ${t}_no_truncate on ${t}`)
          }
        }
      })
    })

    describe("readers", () => {
      it("filters by order, supplier order and period, and pages newest first", async () => {
        const times = [
          "2026-12-01T01:00:00Z",
          "2026-12-01T02:00:00Z",
          "2026-12-01T03:00:00Z",
          "2026-12-02T00:00:00Z",
        ]
        for (const [i, occurred_at] of times.entries()) {
          await service.record(
            entry({
              kind: "supplier_cost",
              amount_minor: -(i + 1),
              supplier_order_id: i < 2 ? "so_1" : "so_2",
              order_id: i < 3 ? "order_1" : "order_2",
              occurred_at,
            })
          )
        }
        const all = await service.listEntries({ store_id: "sc_a" })
        expect(all.count).toBe(4)
        expect(all.entries.map((e) => e.amount_minor)).toEqual([-4, -3, -2, -1])
        const page = await service.listEntries({
          store_id: "sc_a",
          limit: 2,
          offset: 1,
        })
        expect(page.count).toBe(4)
        expect(page.entries.map((e) => e.amount_minor)).toEqual([-3, -2])
        // `to` is exclusive, `from` inclusive.
        const day = await service.listEntries({ store_id: "sc_a", ...PERIOD })
        expect(day.entries.map((e) => e.amount_minor)).toEqual([-3, -2, -1])
        const so1 = await service.listEntries({
          store_id: "sc_a",
          supplier_order_id: "so_1",
        })
        expect(so1.count).toBe(2)
        const o2 = await service.listEntries({
          store_id: "sc_a",
          order_id: "order_2",
        })
        expect(o2.entries).toHaveLength(1)
        expect((await service.listEntries({ store_id: "sc_b" })).count).toBe(0)
      })

      it("clamps limit and offset and refuses a bad kind, status or store", async () => {
        await service.record(entry())
        expect(
          (await service.listEntries({ store_id: "sc_a", limit: 0 })).entries
        ).toHaveLength(1)
        expect(
          (await service.listEntries({ store_id: "sc_a", limit: 9999 })).entries
        ).toHaveLength(1)
        expect(
          (await service.listEntries({ store_id: "sc_a", offset: -5 })).entries
        ).toHaveLength(1)
        expect(
          (
            await failure(
              service.listEntries({ store_id: "sc_a", kind: "x" as never })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (
            await failure(
              service.listEntries({ store_id: "sc_a", status: "x" as never })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (await failure(service.listEntries({ store_id: "" }))).code
        ).toBe("invalid_request")
        expect(
          (
            await failure(
              service.listEntries({ store_id: "sc_a", from: "nope" })
            )
          ).code
        ).toBe("invalid_request")
      })

      it("lists distinct order ids of the period, without entries that have no order", async () => {
        await service.record(
          entry({ order_id: "order_2", idempotency_key: "a" })
        )
        await service.record(
          entry({ order_id: "order_2", idempotency_key: "b" })
        )
        await service.record(
          entry({ order_id: "order_1", idempotency_key: "c" })
        )
        await service.record(
          entry({ order_id: null, kind: "adjustment", idempotency_key: "d" })
        )
        await service.record(
          entry({
            order_id: "order_late",
            occurred_at: "2026-12-05T00:00:00Z",
            idempotency_key: "e",
          })
        )
        expect(
          await service.orderIdsInPeriod({ store_id: "sc_a", ...PERIOD })
        ).toEqual(["order_1", "order_2"])
      })

      it("bounds the order id list at the run cap plus one", async () => {
        await sql(
          `insert into "financial_entry" ("id","store_id","order_id","kind","amount_minor","raw_amount_minor","currency","status","source","source_ref","idempotency_key","occurred_at","recorded_at","recorded_by")
           select 'fent_bulk_' || g, 'sc_a', 'o' || g, 'customer_capture_ref', 1, '{"value":"1","precision":20}'::jsonb, 'eur', 'confirmed', 'simulation', 'bulk_' || g, 'bulk_' || g, ?::timestamptz, now(), 'system_test'
           from generate_series(1, ?) g`,
          [T, RECON_MAX_ORDERS + 20]
        )
        const ids = await service.orderIdsInPeriod({
          store_id: "sc_a",
          ...PERIOD,
        })
        expect(ids).toHaveLength(RECON_MAX_ORDERS + 1)
      })

      it("refuses an export above the row cap and exports the cap itself", async () => {
        const insert = (count: number) =>
          sql(
            `insert into "financial_entry" ("id","store_id","order_id","kind","amount_minor","raw_amount_minor","currency","status","source","source_ref","idempotency_key","occurred_at","recorded_at","recorded_by")
             select 'fent_exp_' || g, 'sc_a', 'order_1', 'customer_capture_ref', 1, '{"value":"1","precision":20}'::jsonb, 'eur', 'confirmed', 'simulation', 'exp_' || g, 'exp_' || g, ?::timestamptz, now(), 'system_test'
             from generate_series(1, ?) g`,
            [T, count]
          )
        await insert(EXPORT_MAX_ROWS)
        expect(
          await service.exportEntries({ store_id: "sc_a", ...PERIOD })
        ).toHaveLength(EXPORT_MAX_ROWS)
        await service.record(entry({ idempotency_key: "one_more" }))
        const e = await failure(
          service.exportEntries({ store_id: "sc_a", ...PERIOD })
        )
        expect(e).toMatchObject({ code: "range_too_large", status: 400 })
        // Another store is not affected by this store's size.
        expect(
          await service.exportEntries({ store_id: "sc_b", ...PERIOD })
        ).toEqual([])
      })

      it("order totals for an order without entries are empty and never mix stores", async () => {
        await service.record(entry({ store_id: "sc_b", idempotency_key: "b" }))
        expect(await service.orderTotals("sc_a", "order_1")).toEqual([])
        expect(await service.orderTotals("sc_b", "order_1")).toHaveLength(1)
      })
    })
  },
})
