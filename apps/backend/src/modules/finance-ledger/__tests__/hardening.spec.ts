import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import FinancialEntry from "../models/financial-entry"
import ReconciliationDiscrepancy from "../models/reconciliation-discrepancy"
import ReconciliationRun from "../models/reconciliation-run"
import type FinanceLedgerModuleService from "../service"

jest.setTimeout(120000)

/**
 * B114-02 hardening against the database: retried corrections after later
 * corrections, concurrent progressions of one entry, stored totals beyond the
 * safe range, and a stored amount that is not a safe integer.
 */
const T = "2026-12-01T10:00:00.000Z"
const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number; type?: string }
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
        amount_minor: 100,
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
    const fix = (id: string, amount_minor: number, key: string) => ({
      store_id: "sc_a",
      corrects_entry_id: id,
      amount_minor,
      currency: "eur",
      source: "admin" as const,
      source_ref: "fix",
      idempotency_key: key,
      occurred_at: T,
      recorded_by: "user_1",
    })

    describe("corrections are retry-safe", () => {
      it("a retried correction returns the stored row even after later corrections changed the net", async () => {
        const { entry: e } = await service.record(entry())
        const first = await service.correct(fix(e.id, 10, "fix_1"))
        // 100 + 10 - 100 = 10: valid, same direction.
        await service.correct(fix(e.id, -100, "fix_2"))
        for (const [key, amount] of [
          ["fix_1", 10],
          ["fix_2", -100],
        ] as const) {
          const again = await service.correct(fix(e.id, amount, key))
          expect(again.created).toBe(false)
          expect(again.entry.idempotency_key).toBe(key)
        }
        expect((await service.correct(fix(e.id, 10, "fix_1"))).entry.id).toBe(
          first.entry.id
        )
        // The same key with another amount is still a conflict.
        expect(
          (await failure(service.correct(fix(e.id, 11, "fix_1")))).code
        ).toBe("idempotency_conflict")
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.confirmed.customer_capture_ref).toBe(10)
      })
    })

    describe("corrections in the same millisecond (IR-W2-106 L1)", () => {
      it("a retry counts an earlier correction recorded in the same ms (microsecond order)", async () => {
        const { entry: e } = await service.record(entry())
        const cols: string[] = (
          await sql(
            `select column_name from information_schema.columns where table_name = 'financial_entry' order by ordinal_position`
          )
        ).map((c: any) => `"${c.column_name}"`)
        // 100, then +50 (A) and -150 (B) recorded 500 microseconds apart in
        // the same millisecond. The net goes 100 -> 150 -> 0.
        const insert = (id: string, key: string, amount: number, at: string) =>
          sql(
            `insert into "financial_entry" (${cols.join(", ")}) select ${cols
              .map((c) =>
                c === '"id"'
                  ? `'${id}'`
                  : c === '"idempotency_key"'
                    ? `'${key}'`
                    : c === '"amount_minor"'
                      ? `${amount}`
                      : c === '"raw_amount_minor"'
                        ? `'{"value":"${amount}","precision":20}'::jsonb`
                        : c === '"corrects_entry_id"'
                          ? `'${e.id}'`
                          : c === '"kind"'
                            ? `'correction'`
                            : c === '"source"'
                              ? `'admin'`
                              : c === '"source_ref"'
                                ? `'fix'`
                                : c === '"recorded_by"'
                                  ? `'user_1'`
                                  : c === '"recorded_at"'
                                    ? `'${at}'::timestamptz`
                                    : c
              )
              .join(", ")} from "financial_entry" where "id" = ?`,
            [e.id]
          )
        await insert("fent_tie_a", "tie_a", 50, "2026-12-12 10:00:00.123100+00")
        await insert(
          "fent_tie_b",
          "tie_b",
          -150,
          "2026-12-12 10:00:00.123600+00"
        )
        // Retrying B must see A (net 150 -> 0 is valid), not 100 -> -50.
        const again = await service.correct(fix(e.id, -150, "tie_b"))
        expect(again.created).toBe(false)
        expect(again.entry.id).toBe("fent_tie_b")
        const againA = await service.correct(fix(e.id, 50, "tie_a"))
        expect(againA.entry.id).toBe("fent_tie_a")
      })
    })

    describe("corrections under concurrency (IR-W2-106 L2)", () => {
      it("two concurrent corrections with the same key: one row, both get it", async () => {
        const { entry: e } = await service.record(entry())
        const results = await Promise.all([
          service.correct(fix(e.id, -30, "cc_same")),
          service.correct(fix(e.id, -30, "cc_same")),
        ])
        expect(results.filter((r) => r.created)).toHaveLength(1)
        expect(results[0].entry.id).toBe(results[1].entry.id)
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.confirmed.customer_capture_ref).toBe(70)
      })

      it("two concurrent corrections that each zero the entry: exactly one wins, the net never flips", async () => {
        const { entry: e } = await service.record(entry())
        const results = await Promise.allSettled([
          service.correct(fix(e.id, -100, "cc_a")),
          service.correct(fix(e.id, -100, "cc_b")),
        ])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        const lost = results.find((r) => r.status === "rejected") as
          PromiseRejectedResult | undefined
        expect(lost?.reason?.code).toBe("entry_superseded")
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.confirmed.customer_capture_ref).toBe(0)
      })
    })

    describe("progression under concurrency", () => {
      it("two concurrent progressions of one entry: exactly one wins, the net never doubles", async () => {
        const { entry: est } = await service.record(
          entry({
            kind: "supplier_cost",
            amount_minor: -500,
            status: "estimated",
            supplier_order_id: "so_1",
          })
        )
        const go = (key: string, amount: number) =>
          service.progress({
            store_id: "sc_a",
            entry_id: est.id,
            status: "confirmed",
            amount_minor: amount,
            source: "supplier",
            source_ref: "so_1",
            idempotency_key: key,
            occurred_at: T,
            recorded_by: "user_1",
          })
        const results = await Promise.allSettled([
          go("prog_a", -480),
          go("prog_b", -490),
        ])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        const lost = results.find((r) => r.status === "rejected") as
          PromiseRejectedResult | undefined
        expect(lost?.reason?.code).toBe("already_superseded")
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.estimated.supplier_cost).toBe(0)
        expect([-480, -490]).toContain(t.confirmed.supplier_cost)
      })
    })

    describe("stored amounts", () => {
      it("order totals beyond the safe range are null with overflow, never wrong", async () => {
        const big = Number.MAX_SAFE_INTEGER
        await service.record(entry({ amount_minor: big }))
        await service.record(entry({ amount_minor: big }))
        const [t] = await service.orderTotals("sc_a", "order_1")
        expect(t.overflow).toBe(true)
        expect(t.confirmed.customer_capture_ref).toBeNull()
        expect(t.confirmed.net).toBeNull()
      })

      it("a stored amount that is not a safe integer fails loudly instead of being read wrong", async () => {
        const { entry: e } = await service.record(entry())
        const cols: string[] = (
          await sql(
            `select column_name from information_schema.columns where table_name = 'financial_entry' order by ordinal_position`
          )
        ).map((c: any) => `"${c.column_name}"`)
        await sql(
          `insert into "financial_entry" (${cols.join(", ")}) select ${cols
            .map((c) =>
              c === '"id"'
                ? `'fent_bad'`
                : c === '"idempotency_key"'
                  ? `'k_bad'`
                  : c === '"amount_minor"'
                    ? `9007199254740993`
                    : c
            )
            .join(", ")} from "financial_entry" where "id" = ?`,
          [e.id]
        )
        const err = await failure(service.orderTotals("sc_a", "order_1"))
        expect(String((err as any).message)).toMatch(/not a safe integer/)
        const err2 = await failure(service.listEntries({ store_id: "sc_a" }))
        expect(String((err2 as any).message)).toMatch(/not a safe integer/)
        // Another store is not affected.
        expect((await service.listEntries({ store_id: "sc_b" })).count).toBe(0)
      })
    })
  },
})
