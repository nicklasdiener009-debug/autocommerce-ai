import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../../lib/ops/exception-port"
import { SupplierOrderError } from "../../../lib/supplier-orders/errors"
import { SUPPLIER_ORDER_CONNECTORS_KEY } from "../../../lib/supplier-orders/registry"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { cancelSupplierOrder } from "../flows"

/** Unit tests of the cancel flow (B111-01) with a fake module, connector and ledger. */

const STORE = "sc_a"
const ADMIN = { type: "admin" as const, id: "user_1" }
const ORDER = {
  id: "suord_1",
  order_id: "order_1",
  store_id: STORE,
  connector_id: "sim",
  connector_kind: "simulation",
  status: "cancellation_requested",
  currency: "eur",
  confirmed_cost_minor: 1500,
  external_order_ref: "SIM-1",
}

function harness(opts: {
  phase?: "requested" | "cancelled"
  purchased?: boolean
  result?: "cancelled" | "refused" | "parked" | "conflict"
  cancel?: () => Promise<{ outcome: "cancelled" | "refused" | "unknown" }>
  capability?: boolean
  connector?: boolean
  ledgerFails?: boolean
  refundConflict?: boolean
}) {
  const calls: string[] = []
  const outcomes: any[] = []
  const entries: any[] = []
  const service = {
    requestCancellation: jest.fn(async () => ({
      order: ORDER,
      phase: opts.phase ?? "requested",
      purchased: opts.purchased ?? true,
      created: true,
      events: [],
      exceptions: [],
    })),
    recordCancelOutcome: jest.fn(async (i: any) => {
      outcomes.push(i)
      return {
        order: {
          ...ORDER,
          status: opts.result === "cancelled" ? "cancelled" : "accepted",
        },
        result: opts.result ?? "cancelled",
        created: true,
        events: [],
        exceptions: [],
      }
    }),
  }
  const connector = {
    id: "sim",
    kind: "simulation",
    capabilities: { cancel_order: opts.capability ?? true },
    cancelOrder: jest.fn(
      opts.cancel ??
        (async () => {
          calls.push("cancel")
          return { outcome: "cancelled" as const }
        })
    ),
  }
  const ledger = {
    record: jest.fn(async (e: any) => {
      if (opts.ledgerFails)
        throw Object.assign(new Error("x"), { code: "db_down" })
      if (opts.refundConflict && e.kind === "supplier_refund")
        throw Object.assign(new Error("x"), { code: "idempotency_conflict" })
      entries.push(e)
      return { entry: { id: "fe_1" }, created: true }
    }),
  }
  const registry = {
    byId: (id: string) =>
      opts.connector === false || id !== "sim" ? undefined : connector,
    forSupplier: () => connector,
  }
  const map: Record<string, unknown> = {
    [SUPPLIER_ORDER_MODULE]: service,
    [SUPPLIER_ORDER_CONNECTORS_KEY]: registry,
    [FINANCE_LEDGER_MODULE]: ledger,
    [EXCEPTION_PORT_KEY]: new RecordingExceptionPort(),
    logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`not registered: ${k}`)
      return map[k]
    },
  }
  const run = () =>
    cancelSupplierOrder(container, {
      supplier_order_id: ORDER.id,
      store_id: STORE,
      actor: ADMIN,
    })
  return { run, service, connector, ledger, outcomes, entries, calls }
}

describe("cancelSupplierOrder", () => {
  it("live purchase: request, supplier cancel, record, cost + refund booked", async () => {
    const t = harness({})
    const r = await t.run()
    expect(t.service.requestCancellation).toHaveBeenCalledWith({
      supplier_order_id: ORDER.id,
      store_id: STORE,
      actor: ADMIN,
      reason_code: "admin_cancel",
    })
    expect(t.connector.cancelOrder).toHaveBeenCalledWith({
      external_order_ref: "SIM-1",
    })
    expect(t.outcomes[0]).toMatchObject({
      outcome: "cancelled",
      code: "supplier_cancelled",
    })
    expect(r).toMatchObject({
      result: "cancelled",
      supplier_called: true,
      ledger: "recorded",
    })
    expect(t.entries.map((e) => [e.kind, e.amount_minor, e.status])).toEqual([
      ["supplier_cost", -1500, "confirmed"],
      ["supplier_refund", 1500, "pending"],
    ])
  })

  it("a refund amount stated by the supplier is booked confirmed (IR-W2-99 M2)", async () => {
    const t = harness({
      cancel: async () =>
        ({ outcome: "cancelled", refunded_minor: 1200 }) as any,
    })
    await t.run()
    expect(t.entries.map((e) => [e.kind, e.amount_minor, e.status])).toEqual([
      ["supplier_cost", -1500, "confirmed"],
      ["supplier_refund", 1200, "confirmed"],
    ])
  })

  it("a repeat whose pending refund differs from the first booking keeps the first (no failure)", async () => {
    const t = harness({
      phase: "cancelled",
      purchased: true,
      refundConflict: true,
    })
    await expect(t.run()).resolves.toMatchObject({ ledger: "recorded" })
    expect(t.entries.map((e) => e.kind)).toEqual(["supplier_cost"])
  })

  it("before purchase: no connector call, no ledger", async () => {
    const t = harness({ phase: "cancelled", purchased: false })
    const r = await t.run()
    expect(r).toMatchObject({
      result: "cancelled",
      supplier_called: false,
      ledger: "none",
    })
    expect(t.connector.cancelOrder).not.toHaveBeenCalled()
    expect(t.service.recordCancelOutcome).not.toHaveBeenCalled()
    expect(t.ledger.record).not.toHaveBeenCalled()
  })

  it("a repeat on an already cancelled purchase re-books the ledger idempotently, no connector call", async () => {
    const t = harness({ phase: "cancelled", purchased: true })
    const r = await t.run()
    expect(r).toMatchObject({
      result: "cancelled",
      supplier_called: false,
      ledger: "recorded",
    })
    expect(t.connector.cancelOrder).not.toHaveBeenCalled()
    expect(t.entries).toHaveLength(2)
  })

  it("refused: recorded as refused, only the cost is booked", async () => {
    const t = harness({
      cancel: async () => ({ outcome: "refused" }),
      result: "refused",
    })
    const r = await t.run()
    expect(t.outcomes[0]).toMatchObject({ outcome: "refused" })
    expect(r).toMatchObject({ result: "refused", ledger: "recorded" })
    expect(t.entries.map((e) => e.kind)).toEqual(["supplier_cost"])
  })

  it.each([
    [
      "connector error",
      {
        cancel: async () => {
          throw new SupplierOrderError("network", "maybe_sent", true)
        },
      },
      "network",
      true,
    ],
    [
      "unexpected error",
      {
        cancel: async () => {
          throw new Error("boom")
        },
      },
      "cancel_failed",
      true,
    ],
    [
      "unsafe error code",
      {
        cancel: async () => {
          throw new SupplierOrderError("Bad Code!", "maybe_sent", true)
        },
      },
      "cancel_failed",
      true,
    ],
    ["no capability", { capability: false }, "capability_unsupported", false],
    ["no connector", { connector: false }, "connector_unavailable", false],
  ])("%s: parked as unknown, no ledger", async (_n, o, code, called) => {
    const t = harness({ ...(o as any), result: "parked" })
    const r = await t.run()
    expect(t.outcomes[0]).toMatchObject({ outcome: "unknown", code })
    expect(r).toMatchObject({
      result: "parked",
      supplier_called: called,
      ledger: "none",
    })
    expect(t.ledger.record).not.toHaveBeenCalled()
  })

  it("a cancel that never answers times out as unknown", async () => {
    jest.useFakeTimers()
    try {
      const t = harness({
        cancel: () => new Promise(() => undefined),
        result: "parked",
      })
      const p = t.run()
      await jest.advanceTimersByTimeAsync(15_001)
      await expect(p).resolves.toMatchObject({
        result: "parked",
        code: "timeout",
      })
    } finally {
      jest.useRealTimers()
    }
  })

  it("a ledger failure is reported, not thrown (a retry books it)", async () => {
    const t = harness({ ledgerFails: true })
    await expect(t.run()).resolves.toMatchObject({
      result: "cancelled",
      ledger: "failed",
    })
  })

  it("a refusal from the module propagates (409 in the route)", async () => {
    const t = harness({})
    const err = Object.assign(new Error("x"), {
      code: "supplier_order_in_flight",
      status: 409,
    })
    t.service.requestCancellation.mockRejectedValueOnce(err)
    await expect(t.run()).rejects.toBe(err)
    expect(t.connector.cancelOrder).not.toHaveBeenCalled()
  })
})
