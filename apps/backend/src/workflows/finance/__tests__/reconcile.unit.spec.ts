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
})
