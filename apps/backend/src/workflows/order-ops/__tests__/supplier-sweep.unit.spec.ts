import { pendingExceptionInput, runSupplierOrderSweep } from "../supplier-sweep"

/** The supplier-order sweep with a fake service: bounded, emits, retries pending exceptions. */

const item = (n: number) => ({
  supplier_order_id: `suord_${n}`,
  store_id: "sc_a",
  order_id: `order_${n}`,
  exception: {
    kind: "supplier_submission_uncertain" as const,
    reason_code: "timeout",
    supplier_order_id: `suord_${n}`,
    order_id: `order_${n}`,
    store_id: "sc_a",
  },
})

function deps(
  service: Record<string, unknown>,
  open: (i: any) => Promise<boolean>
) {
  const logs: unknown[][] = []
  return {
    logs,
    d: {
      supplier: { service } as any,
      openException: jest.fn(open),
      log: (...a: unknown[]) => logs.push(a),
    },
  }
}

describe("runSupplierOrderSweep", () => {
  it("sweeps expired submissions with a bounded limit and hands the result to emit", async () => {
    const swept = {
      swept: ["suord_1"],
      events: [{ type: "ac.supplier_order.uncertain" }],
      exceptions: [],
    }
    const service = {
      sweepExpiredSubmissions: jest.fn(async () => swept),
      listPendingExceptions: jest.fn(async () => []),
      clearPendingException: jest.fn(),
    }
    const emit = jest.fn(async () => undefined)
    const { d } = deps(service, async () => true)
    expect(await runSupplierOrderSweep(d, { limit: 9999, emit })).toEqual({
      swept: 1,
      exceptions_opened: 0,
      exceptions_failed: 0,
    })
    expect(service.listPendingExceptions).toHaveBeenCalledWith({ limit: 500 })
    expect(service.sweepExpiredSubmissions).toHaveBeenCalledWith({ limit: 500 })
    expect(emit).toHaveBeenCalledWith(swept)
    await runSupplierOrderSweep(d)
    expect(service.sweepExpiredSubmissions).toHaveBeenLastCalledWith({
      limit: 50,
    })
  })

  it("opens pending exceptions through the port and clears only what was opened", async () => {
    const service = {
      sweepExpiredSubmissions: async () => ({
        swept: [],
        events: [],
        exceptions: [],
      }),
      listPendingExceptions: jest.fn(async () => [item(1), item(2)]),
      clearPendingException: jest.fn(async () => ({ cleared: true })),
    }
    const { d, logs } = deps(service, async (i) => i.subject_id === "suord_1")
    expect(await runSupplierOrderSweep(d, { limit: 0 })).toEqual({
      swept: 0,
      exceptions_opened: 1,
      exceptions_failed: 1,
    })
    expect(service.listPendingExceptions).toHaveBeenCalledWith({ limit: 1 })
    expect(service.clearPendingException).toHaveBeenCalledTimes(1)
    expect(service.clearPendingException).toHaveBeenCalledWith({
      supplier_order_id: "suord_1",
      store_id: "sc_a",
      kind: "supplier_submission_uncertain",
      reason_code: "timeout",
    })
    expect(d.openException.mock.calls[0][0]).toMatchObject({
      dedupe_key: "supplier_submission_uncertain:suord_1:timeout",
      severity: "high",
      recommended_action: "confirm_with_supplier",
    })
    expect(logs).toEqual([
      ["warn", "supplier_sweep.exceptions_failed", { failed: 1 }],
    ])
  })

  it("uses the same severity and action as the supplier steps, with defaults for other kinds", () => {
    expect(
      pendingExceptionInput({
        kind: "inventory_shortage",
        reason_code: "r",
        supplier_order_id: "s",
        order_id: "o",
        store_id: "x",
      })
    ).toMatchObject({
      severity: "medium",
      recommended_action: "review",
      subject_type: "supplier_order",
    })
  })
})
