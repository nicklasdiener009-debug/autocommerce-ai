import {
  ContainerRegistrationKeys,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import { asValue } from "@medusajs/framework/awilix"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { reconcileFinanceWorkflow } from "../reconcile"

/**
 * AG-015-07: the reconciliation workflow wiring (workflows/finance/
 * reconcile.ts had no test). Fakes stand in for Query, the ledger and the
 * exception port; the point is that the store scope reaches the ledger run
 * and each stored discrepancy opens exactly one exception.
 */
const request = {
  store_id: "sc_a",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-02T00:00:00Z",
  requested_by: "user_1",
  started_at: "2026-12-02T00:00:01Z",
}
const disc = (n: number) => ({
  id: `disc_${n}`,
  store_id: "sc_a",
  order_id: `o_${n}`,
  code: "ledger_missing",
  dedupe_key: `dk_${n}`,
  ref: null,
  expected_minor: 1000,
  actual_minor: 0,
  currency: "eur",
})

function container(over: { open?: jest.Mock; run?: jest.Mock } = {}) {
  const ledger = {
    orderIdsInPeriod: jest.fn(async () => ["o_1", "o_2"]),
    listEntries: jest.fn(async () => ({ count: 0 })),
    runReconciliation:
      over.run ??
      jest.fn(async () => ({
        run: { id: "run_1", rule_version: "recon-v1" },
        discrepancies: [disc(1), disc(2)],
      })),
  }
  const open =
    over.open ??
    jest.fn(async (e: any) => ({ id: `exc_${e.subject_id}`, created: true }))
  const query = {
    graph: jest.fn(async (args: any) => ({
      data:
        args.fields.length === 1
          ? []
          : ((args.filters?.id as string[]) ?? []).map((id) => ({
              id,
              sales_channel_id: "sc_a",
              currency_code: "eur",
              payment_collections: [],
            })),
    })),
  }
  const reg: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: query,
    [FINANCE_LEDGER_MODULE]: ledger,
    [EXCEPTION_PORT_KEY]: { open },
  }
  const c = createMedusaContainer()
  for (const [k, v] of Object.entries(reg)) c.register(k, asValue(v))
  return { ledger, open, c: c as never }
}

describe("reconcileFinanceWorkflow", () => {
  it("runs the ledger reconciliation for the request's store and period only", async () => {
    const t = container()
    const { result } = await reconcileFinanceWorkflow(t.c).run({
      input: request,
    })
    expect(t.ledger.runReconciliation).toHaveBeenCalledTimes(1)
    expect(t.ledger.runReconciliation).toHaveBeenCalledWith(
      expect.objectContaining({
        store_id: "sc_a",
        from: request.from,
        to: request.to,
        created_by: "user_1",
      })
    )
    expect(result.run.id).toBe("run_1")
  })

  it("opens one finance exception per discrepancy, deduped on the stored key", async () => {
    const t = container()
    const { result } = await reconcileFinanceWorkflow(t.c).run({
      input: request,
    })
    expect(t.open).toHaveBeenCalledTimes(2)
    expect(t.open.mock.calls.map((c) => c[0].dedupe_key)).toEqual([
      "dk_1",
      "dk_2",
    ])
    expect(t.open.mock.calls[0][0]).toMatchObject({
      kind: "reconciliation_discrepancy",
      store_id: "sc_a",
      responsible_role: "finance",
    })
    expect(result.exceptions).toHaveLength(2)
  })

  it("opens no exception when the run finds nothing", async () => {
    const t = container({
      run: jest.fn(async () => ({
        run: { id: "run_2", rule_version: "recon-v1" },
        discrepancies: [],
      })),
    })
    const { result } = await reconcileFinanceWorkflow(t.c).run({
      input: request,
    })
    expect(t.open).not.toHaveBeenCalled()
    expect(result.exceptions).toEqual([])
  })

  it("a failing exception port surfaces as an error (the stored run is kept, nothing is swallowed)", async () => {
    const t = container({
      open: jest.fn(async () => {
        throw new Error("port down")
      }),
    })
    const out = await reconcileFinanceWorkflow(t.c).run({
      input: request,
      throwOnError: false,
    })
    expect(out.errors.length).toBeGreaterThan(0)
    expect(t.ledger.runReconciliation).toHaveBeenCalledTimes(1)
  })

  // B141-04 failure injection at each step. The run is an append-only audit
  // record (no compensation by design); the repair is a rerun, and the
  // exception port dedupes on each discrepancy's stable key.
  it("a failing read (step 1) stores no run and opens nothing", async () => {
    const t = container()
    ;(t.c as any).resolve(ContainerRegistrationKeys.QUERY).graph = jest.fn(
      async () => {
        throw new Error("db down")
      }
    )
    const out = await reconcileFinanceWorkflow(t.c).run({
      input: request,
      throwOnError: false,
    })
    expect(out.errors.length).toBeGreaterThan(0)
    expect(t.ledger.runReconciliation).not.toHaveBeenCalled()
    expect(t.open).not.toHaveBeenCalled()
  })

  it("a failing ledger run (step 2) opens no exception", async () => {
    const t = container({
      run: jest.fn(async () => {
        throw new Error("tx rolled back")
      }),
    })
    const out = await reconcileFinanceWorkflow(t.c).run({
      input: request,
      throwOnError: false,
    })
    expect(out.errors.length).toBeGreaterThan(0)
    expect(t.open).not.toHaveBeenCalled()
  })

  it("exceptions half opened (step 3): a rerun opens the rest without duplicates", async () => {
    const opened = new Map<string, string>()
    let fail = true
    const open = jest.fn(async (e: any) => {
      if (fail && opened.size === 1) throw new Error("port down")
      const had = opened.get(e.dedupe_key)
      if (had) return { id: had, created: false }
      opened.set(e.dedupe_key, `exc_${e.subject_id}`)
      return { id: `exc_${e.subject_id}`, created: true }
    })
    const t = container({ open })
    const first = await reconcileFinanceWorkflow(t.c).run({
      input: request,
      throwOnError: false,
    })
    expect(first.errors.length).toBeGreaterThan(0)
    expect([...opened.keys()]).toEqual(["dk_1"])
    fail = false
    const { result } = await reconcileFinanceWorkflow(t.c).run({
      input: request,
    })
    expect([...opened.keys()]).toEqual(["dk_1", "dk_2"])
    expect(result.exceptions.map((x: any) => x.created)).toEqual([false, true])
  })
})
