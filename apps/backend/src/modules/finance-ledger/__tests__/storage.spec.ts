import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211164431 } from "../migrations/Migration20261211164431"
import { Migration20261212091500 } from "../migrations/Migration20261212091500"
import FinancialEntry from "../models/financial-entry"
import ReconciliationDiscrepancy from "../models/reconciliation-discrepancy"
import ReconciliationRun from "../models/reconciliation-run"
import { EXPORT_MAX_ROWS, REMOVED_WRITERS } from "../service"
import type FinanceLedgerModuleService from "../service"

jest.setTimeout(120000)

const T = "2026-12-01T10:00:00.000Z"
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
    const cost = (over: Record<string, unknown> = {}) => ({
      store_id: "sc_a",
      order_id: "order_1",
      supplier_order_id: "so_1",
      kind: "supplier_cost" as const,
      amount_minor: -1000,
      currency: "eur",
      status: "estimated" as const,
      source: "simulation" as const,
      source_ref: "so_1",
      idempotency_key: "cost:so_1",
      occurred_at: T,
      recorded_by: "system_test",
      ...over,
    })
    const corr = (over: Record<string, unknown>) =>
      ({
        store_id: "sc_a",
        amount_minor: 100,
        currency: "eur",
        source: "admin" as const,
        source_ref: "fix_1",
        idempotency_key: "corr:1",
        occurred_at: T,
        recorded_by: "user_1",
        ...over,
      }) as any

    describe("service surface", () => {
      it("has no create, update, upsert, delete, soft-delete or restore method", () => {
        const names = new Set<string>()
        for (
          let o: any = service;
          o && o !== Object.prototype;
          o = Object.getPrototypeOf(o)
        ) {
          for (const n of Object.getOwnPropertyNames(o)) names.add(n)
        }
        const writers = [...names].filter(
          (n) =>
            /^(create|update|upsert|delete|softDelete|restore)/.test(n) &&
            typeof (service as any)[n] === "function"
        )
        expect(writers).toEqual([])
        for (const n of REMOVED_WRITERS)
          expect((service as any)[n]).toBeUndefined()
        expect(typeof service.record).toBe("function")
        expect(typeof service.listFinancialEntries).toBe("function")
      })
    })

    describe("entries", () => {
      it("records once per idempotency key and refuses a different reuse", async () => {
        const a = await service.record(cost())
        expect(a.created).toBe(true)
        expect(a.entry).toMatchObject({
          amount_minor: -1000,
          kind: "supplier_cost",
          status: "estimated",
        })
        const b = await service.record(cost())
        expect(b).toEqual({ entry: a.entry, created: false })
        expect(
          (await failure(service.record(cost({ amount_minor: -999 })))).code
        ).toBe("idempotency_conflict")
        expect(
          (await failure(service.record(cost({ kind: "correction" } as never))))
            .code
        ).toBe("invalid_request")
        const [{ n }] = await sql(
          `select count(*)::int as n from financial_entry`
        )
        expect(n).toBe(1)
      })

      it("concurrent records with one key write one row", async () => {
        const results = await Promise.all(
          Array.from({ length: 8 }, () => service.record(cost()))
        )
        expect(results.filter((r) => r.created)).toHaveLength(1)
        expect(new Set(results.map((r) => r.entry.id)).size).toBe(1)
      })

      it("stores amounts beyond 32-bit exactly", async () => {
        const big = -(2 ** 52)
        const { entry } = await service.record(
          cost({ amount_minor: big, idempotency_key: "big" })
        )
        expect(entry.amount_minor).toBe(big)
      })

      it("corrects within store and currency, idempotently, never flipping direction", async () => {
        const { entry: target } = await service.record(cost())
        const c = await service.correct(corr({ corrects_entry_id: target.id }))
        expect(c.created).toBe(true)
        expect(c.entry).toMatchObject({
          kind: "correction",
          corrects_entry_id: target.id,
          status: "estimated",
          order_id: "order_1",
        })
        // Replay after it already counted still returns the first row.
        expect(
          await service.correct(corr({ corrects_entry_id: target.id }))
        ).toEqual({ entry: c.entry, created: false })
        expect(
          (
            await failure(
              service.correct(
                corr({ corrects_entry_id: target.id, amount_minor: 50 })
              )
            )
          ).code
        ).toBe("idempotency_conflict")
        expect(
          (
            await failure(
              service.correct(
                corr({
                  corrects_entry_id: target.id,
                  store_id: "sc_b",
                  idempotency_key: "x2",
                })
              )
            )
          ).status
        ).toBe(404)
        expect(
          (
            await failure(
              service.correct(
                corr({
                  corrects_entry_id: target.id,
                  currency: "usd",
                  idempotency_key: "x3",
                })
              )
            )
          ).code
        ).toBe("currency_mismatch")
        expect(
          (
            await failure(
              service.correct(
                corr({
                  corrects_entry_id: target.id,
                  amount_minor: 1000,
                  idempotency_key: "x4",
                })
              )
            )
          ).code
        ).toBe("correction_flips_sign")
        expect(
          (
            await failure(
              service.correct(
                corr({ corrects_entry_id: c.entry.id, idempotency_key: "x5" })
              )
            )
          ).code
        ).toBe("correction_of_correction")
        expect(
          (
            await failure(
              service.correct(
                corr({
                  corrects_entry_id: "fent_missing",
                  idempotency_key: "x6",
                })
              )
            )
          ).status
        ).toBe(404)
      })

      it("serialises concurrent corrections so the net never flips", async () => {
        const { entry: target } = await service.record(cost())
        const results = await Promise.allSettled(
          Array.from({ length: 6 }, (_, i) =>
            service.correct(
              corr({
                corrects_entry_id: target.id,
                amount_minor: 400,
                idempotency_key: `cc:${i}`,
              })
            )
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2)
        const totals = await service.orderTotals("sc_a", "order_1")
        expect(totals[0].estimated.supplier_cost).toBe(-200)
      })

      it("progresses status by new entries only", async () => {
        const { entry: est } = await service.record(cost())
        const p = await service.progress({
          store_id: "sc_a",
          entry_id: est.id,
          status: "confirmed",
          amount_minor: -1100,
          source: "supplier",
          source_ref: "inv_1",
          idempotency_key: "confirm:so_1",
          occurred_at: T,
          recorded_by: "system_test",
        })
        expect(p.created).toBe(true)
        expect(p.entry).toMatchObject({
          status: "confirmed",
          amount_minor: -1100,
        })
        expect(p.correction).toMatchObject({
          corrects_entry_id: est.id,
          amount_minor: 1000,
          idempotency_key: "confirm:so_1:supersede",
        })
        const again = await service.progress({
          store_id: "sc_a",
          entry_id: est.id,
          status: "confirmed",
          amount_minor: -1100,
          source: "supplier",
          source_ref: "inv_1",
          idempotency_key: "confirm:so_1",
          occurred_at: T,
          recorded_by: "system_test",
        })
        expect(again).toEqual({ ...p, created: false })
        expect(
          (
            await failure(
              service.progress({
                store_id: "sc_a",
                entry_id: est.id,
                status: "confirmed",
                amount_minor: -1,
                source: "supplier",
                source_ref: "inv_1",
                idempotency_key: "confirm:so_1",
                occurred_at: T,
                recorded_by: "system_test",
              })
            )
          ).code
        ).toBe("idempotency_conflict")
        expect(
          (
            await failure(
              service.progress({
                store_id: "sc_a",
                entry_id: est.id,
                status: "pending",
                amount_minor: -1,
                source: "supplier",
                source_ref: "inv_2",
                idempotency_key: "p2",
                occurred_at: T,
                recorded_by: "system_test",
              })
            )
          ).code
        ).toBe("already_superseded")
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.estimated.supplier_cost).toBe(0)
        expect(t.confirmed.supplier_cost).toBe(-1100)
        const [{ n }] = await sql(
          `select count(*)::int as n from financial_entry`
        )
        expect(n).toBe(3)
      })

      it("lists, filters and exports per store only", async () => {
        await service.record(cost())
        await service.record(
          cost({
            idempotency_key: "k2",
            occurred_at: "2026-12-03T00:00:00Z",
            kind: "payment_fee",
            amount_minor: -30,
          })
        )
        await service.record(cost({ idempotency_key: "k3", store_id: "sc_b" }))
        const all = await service.listEntries({ store_id: "sc_a" })
        expect(all.count).toBe(2)
        expect(all.entries[0].kind).toBe("payment_fee")
        expect(
          (await service.listEntries({ store_id: "sc_a", kind: "payment_fee" }))
            .count
        ).toBe(1)
        expect(
          (
            await service.listEntries({
              store_id: "sc_a",
              status: "estimated",
              order_id: "order_1",
              supplier_order_id: "so_1",
            })
          ).count
        ).toBe(2)
        expect(
          (
            await service.listEntries({
              store_id: "sc_a",
              from: "2026-12-02T00:00:00Z",
            })
          ).count
        ).toBe(1)
        expect(
          (
            await service.listEntries({
              store_id: "sc_a",
              to: "2026-12-02T00:00:00Z",
              limit: 1,
              offset: 0,
            })
          ).entries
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
          (await service.exportEntries({ store_id: "sc_b" })).map(
            (e) => e.store_id
          )
        ).toEqual(["sc_b"])
        expect(
          await service.orderIdsInPeriod({
            store_id: "sc_a",
            from: "2026-11-01T00:00:00Z",
            to: "2027-01-01T00:00:00Z",
          })
        ).toEqual(["order_1"])
      })
    })

    describe("reconciliation storage", () => {
      it("stores the run and its discrepancies with dedupe keys", async () => {
        await service.record(
          cost({
            kind: "customer_capture_ref",
            amount_minor: 900,
            status: "confirmed",
            idempotency_key: "cap",
            supplier_order_id: null,
          })
        )
        await service.record(
          cost({
            order_id: "order_2",
            kind: "customer_capture_ref",
            amount_minor: 500,
            status: "confirmed",
            idempotency_key: "cap2",
            store_id: "sc_b",
          })
        )
        const { run, discrepancies } = await service.runReconciliation({
          store_id: "sc_a",
          from: "2026-12-01T00:00:00Z",
          to: "2026-12-02T00:00:00Z",
          started_at: T,
          created_by: "user_1",
          orders: [
            {
              order_id: "order_1",
              facts: {
                order_id: "order_1",
                currency: "eur",
                captured_minor: 1000,
                refunds: [],
              },
              supplier_orders: null,
            },
            // order_2's entry belongs to another store: it is not read.
            {
              order_id: "order_2",
              facts: null,
              facts_reason: "no_payments",
              supplier_orders: [{ supplier_order_id: "so_9", currency: "eur" }],
            },
          ],
        })
        expect(run).toMatchObject({
          store_id: "sc_a",
          rule_version: "recon-v1",
          created_by: "user_1",
        })
        expect(run.summary).toMatchObject({
          orders: 2,
          entries: 1,
          discrepancies: 2,
          supplier_cost_check: "partial",
        })
        expect(
          discrepancies.map((d) => [
            d.order_id,
            d.code,
            d.expected_minor,
            d.actual_minor,
          ])
        ).toEqual([
          ["order_1", "capture_ref_mismatch", 1000, 900],
          ["order_2", "supplier_cost_missing", null, 0],
        ])
        expect(discrepancies[0].dedupe_key).toBe(
          "recon-v1:sc_a:order_1:capture_ref_mismatch:capture"
        )
        const got = await service.getRun(run.id, "sc_a")
        expect(got.discrepancies).toHaveLength(2)
        expect((await failure(service.getRun(run.id, "sc_b"))).status).toBe(404)
      })

      it("matches a booked post-purchase Stripe TEST refund (AG-009-08)", async () => {
        const capture = cost({
          kind: "customer_capture_ref",
          amount_minor: 5000,
          status: "confirmed",
          source: "stripe_test",
          source_ref: "pay_1",
          idempotency_key: "pp:cap",
          supplier_order_id: null,
        })
        await service.record(capture)
        await service.record(
          cost({
            kind: "customer_refund_ref",
            amount_minor: -1500,
            status: "confirmed",
            source: "stripe_test",
            source_ref: "stripe_test:re_1",
            refund_request_id: "pprfd_1",
            idempotency_key: "sc_a:customer_refund_ref:pprfd_1:v1",
            supplier_order_id: null,
          })
        )
        const order = (provider_refunds: unknown) => ({
          store_id: "sc_a",
          from: "2026-12-01T00:00:00Z",
          to: "2026-12-02T00:00:00Z",
          started_at: T,
          created_by: "user_1",
          orders: [
            {
              order_id: "order_1",
              facts: {
                order_id: "order_1",
                currency: "eur",
                captured_minor: 5000,
                refunds: [],
              },
              supplier_orders: null,
              provider_refunds: provider_refunds as never,
            },
          ],
        })
        const fact = {
          refund_request_id: "pprfd_1",
          source_ref: "stripe_test:re_1",
          currency: "eur",
          amount_minor: 1500,
        }
        const ok = await service.runReconciliation(order([fact]))
        expect(ok.discrepancies).toEqual([])
        expect(ok.run.summary).toMatchObject({
          discrepancies: 0,
          provider_refund_check: "run",
        })
        // Without the source the reference is still reported (fail closed).
        const unread = await service.runReconciliation(order(null))
        expect(unread.run.summary).toMatchObject({
          provider_refund_check: "not_run_no_source",
        })
        expect(
          unread.discrepancies.map((d) => [d.code, d.ref, d.actual_minor])
        ).toEqual([["refund_ref_unmatched", "stripe_test:re_1", 1500]])
        // Malformed facts mark only that order not read, never half-matched
        // and never failing the whole run (IR-W2-68 L1).
        for (const bad of [
          { ...fact, amount_minor: 15.5 },
          { ...fact, amount_minor: 0 },
          { ...fact, source_ref: "re_1" },
          { ...fact, currency: "EUR" },
          { ...fact, refund_request_id: "" },
          "x",
        ]) {
          const r = await service.runReconciliation(order([bad]))
          expect(r.run.summary).toMatchObject({
            provider_refund_check: "not_run_no_source",
          })
          expect(r.discrepancies.map((d) => d.code)).toEqual([
            "refund_ref_unmatched",
          ])
        }
      })

      it("validates the run input", async () => {
        const base = {
          store_id: "sc_a",
          from: "2026-12-01T00:00:00Z",
          to: "2026-12-02T00:00:00Z",
          started_at: T,
          created_by: "user_1",
          orders: [],
        }
        expect(
          (await service.runReconciliation(base)).run.summary
        ).toMatchObject({ orders: 0, supplier_cost_check: "not_run_no_source" })
        expect(
          (await failure(service.runReconciliation({ ...base, to: base.from })))
            .code
        ).toBe("invalid_request")
        expect(
          (
            await failure(
              service.runReconciliation({ ...base, orders: undefined as never })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (
            await failure(
              service.runReconciliation({
                ...base,
                orders: Array.from({ length: 501 }, (_, i) => ({
                  order_id: `o${i}`,
                  facts: null,
                  supplier_orders: null,
                })),
              })
            )
          ).code
        ).toBe("scope_too_large")
        expect(
          (
            await failure(
              service.runReconciliation({
                ...base,
                orders: [
                  {
                    order_id: "o1",
                    facts: {
                      order_id: "o2",
                      currency: "eur",
                      captured_minor: 0,
                      refunds: [],
                    },
                    supplier_orders: [],
                  },
                ],
              })
            )
          ).code
        ).toBe("invalid_request")
      })
    })

    describe("source", () => {
      it("accepts a stripe_test entry and the database check rejects an unknown source", async () => {
        const { entry, created } = await service.record(
          cost({
            source: "stripe_test",
            source_ref: "evt_test_1",
            idempotency_key: "src:stripe_test",
          })
        )
        expect(created).toBe(true)
        expect(entry.source).toBe("stripe_test")
        const [row] = await sql(
          `select source from financial_entry where id = ?`,
          [entry.id]
        )
        expect(row.source).toBe("stripe_test")

        // bypass the service validation: the constraint itself must refuse
        await expect(
          sql(
            `insert into "financial_entry" ("id", "store_id", "kind", "amount_minor", "raw_amount_minor", "currency", "status", "source", "source_ref", "idempotency_key", "occurred_at", "recorded_at", "recorded_by")
             values ('fent_badsrc', 'sc_a', 'supplier_cost', -1, '-1'::jsonb, 'eur', 'estimated', 'bogus_source', 'x', 'src:bogus', now(), now(), 'system_test')`
          )
        ).rejects.toThrow(/financial_entry_source_check/)
        const rows = await sql(
          `select id from financial_entry where idempotency_key = 'src:bogus'`
        )
        expect(rows).toHaveLength(0)
      })
    })

    describe("chargebacks (AG-008-06, 4.7.1)", () => {
      const cb = (over: Record<string, unknown>) =>
        cost({
          kind: "chargeback",
          supplier_order_id: null,
          status: "confirmed",
          source: "stripe",
          ...over,
        })
      it("stores a chargeback and a reversal, each with its sign checked", async () => {
        const { entry: out } = await service.record(
          cb({
            amount_minor: -500,
            source_ref: "dp_1",
            idempotency_key: "cb:1",
          })
        )
        const { entry: back } = await service.record(
          cb({
            kind: "chargeback_reversal",
            amount_minor: 500,
            source_ref: "dp_1r",
            idempotency_key: "cb:1r",
          })
        )
        expect([out.amount_minor, back.amount_minor]).toEqual([-500, 500])
        for (const bad of [
          cb({ amount_minor: 5, idempotency_key: "cb:bad1" }),
          cb({
            kind: "chargeback_reversal",
            amount_minor: -5,
            idempotency_key: "cb:bad2",
          }),
        ])
          expect((await failure(service.record(bad))).code).toBe(
            "invalid_direction"
          )
      })
      it("reads chargebacks and corrections of the given orders of one store only", async () => {
        const { entry: a } = await service.record(
          cb({
            amount_minor: -700,
            source_ref: "dp_a",
            idempotency_key: "cb:a",
          })
        )
        await service.correct(
          corr({ corrects_entry_id: a.id, idempotency_key: "corr:a" })
        )
        await service.record(
          cb({
            order_id: "order_2",
            amount_minor: -1,
            source_ref: "dp_b",
            idempotency_key: "cb:b",
          })
        )
        await service.record(
          cb({
            store_id: "sc_b",
            amount_minor: -2,
            source_ref: "dp_c",
            idempotency_key: "cb:c",
          })
        )
        await service.record(cost({ idempotency_key: "cost:x" }))
        const got = await service.chargebackEntriesForOrders({
          store_id: "sc_a",
          order_ids: ["order_1", "order_1"],
        })
        expect(got.map((e) => [e.kind, e.amount_minor]).sort()).toEqual(
          [
            ["chargeback", -700],
            ["correction", 100],
          ].sort()
        )
        expect(
          await service.chargebackEntriesForOrders({
            store_id: "sc_a",
            order_ids: [],
          })
        ).toEqual([])
        expect(
          (
            await failure(
              service.chargebackEntriesForOrders({
                store_id: "sc_a",
                order_ids: ["bad id"],
              })
            )
          ).code
        ).toBe("invalid_request")
      })
      it("the AG-008-06 migration allows the two new discrepancy codes and no others", async () => {
        const m = new Migration20261212091500({} as never, {} as never)
        await m.up()
        for (const q of m.getQueries() as unknown as string[]) await sql(q)
        const ins = (code: string, id: string) =>
          sql(
            `insert into reconciliation_discrepancy (id, run_id, store_id, code, ref, details, dedupe_key) values (?, 'run_1', 'sc_a', ?, 'r', '{}', ?)`,
            [id, code, id]
          )
        await ins("chargebacks_exceed_captures", "d1")
        await ins("chargeback_reversal_unmatched", "d2")
        await ins("refund_ref_missing", "d3")
        await expect(ins("made_up_code", "d4")).rejects.toThrow(/check/)
        // The entry kind check takes chargeback_reversal.
        const { entry } = await service.record(
          cb({
            kind: "chargeback_reversal",
            amount_minor: 1,
            idempotency_key: "cb:mig",
          })
        )
        expect(entry.kind).toBe("chargeback_reversal")
        // down still runs once rows use the new values (NOT VALID checks),
        // and new rows are checked against the narrower lists again.
        const d = new Migration20261212091500({} as never, {} as never)
        await d.down()
        for (const q of d.getQueries() as unknown as string[]) await sql(q)
        await expect(ins("chargebacks_exceed_captures", "d5")).rejects.toThrow(
          /check/
        )
        await ins("refund_ref_missing", "d6")
      })
    })

    describe("migration", () => {
      it("blocks UPDATE and DELETE at the database level", async () => {
        const m = new Migration20261211164431({} as never, {} as never)
        await m.up()
        for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
          /trigger|function/i.test(q)
        ))
          await sql(q)
        // IR-W2-36 L3: always drop the triggers, also when an assertion fails,
        // so later tests' cleanup (delete/truncate) is not blocked.
        try {
          const { entry } = await service.record(cost())
          await expect(
            sql(`update financial_entry set amount_minor = 0 where id = ?`, [
              entry.id,
            ])
          ).rejects.toThrow(/finance_ledger_insert_only/)
          await expect(
            sql(`delete from financial_entry where id = ?`, [entry.id])
          ).rejects.toThrow(/finance_ledger_insert_only/)
          const [{ amount_minor }] = await sql(
            `select amount_minor from financial_entry where id = ?`,
            [entry.id]
          )
          expect(Number(amount_minor)).toBe(-1000)
          await expect(sql(`truncate financial_entry`)).rejects.toThrow(
            /finance_ledger_insert_only/
          )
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

    describe("AG-015-07 export bound", () => {
      it("exports exactly the row limit and refuses one more (400 range_too_large), per store", async () => {
        const { entry } = await service.record(
          cost({ idempotency_key: "seed" })
        )
        const cols: string[] = (
          await sql(
            `select column_name from information_schema.columns where table_name = 'financial_entry' order by ordinal_position`
          )
        ).map((c: any) => `"${c.column_name}"`)
        const fill = (prefix: string, n: number) =>
          sql(
            `insert into "financial_entry" (${cols.join(", ")}) select ${cols
              .map((c) =>
                c === '"id"'
                  ? `'${prefix}_' || g`
                  : c === '"idempotency_key"'
                    ? `'${prefix}_key_' || g`
                    : c
              )
              .join(
                ", "
              )} from "financial_entry", generate_series(1, ${n}) g where "id" = ?`,
            [entry.id]
          )
        await fill("fe_gen", EXPORT_MAX_ROWS - 1)
        expect((await service.exportEntries({ store_id: "sc_a" })).length).toBe(
          EXPORT_MAX_ROWS
        )
        await fill("fe_extra", 1)
        expect(
          await failure(service.exportEntries({ store_id: "sc_a" }))
        ).toMatchObject({ code: "range_too_large", status: 400 })
        expect((await service.exportEntries({ store_id: "sc_b" })).length).toBe(
          0
        )
      })
    })
  },
})
