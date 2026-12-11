import { SupplierOrderError } from "../errors"
import {
  ackSchema,
  fulfilmentSchema,
  snapshotSchema,
  trackingSchema,
} from "../schemas"
import {
  ORDER_CAPABILITIES,
  type SupplierOrderConnector,
  type SupplierOrderRequest,
} from "../types"

/**
 * Shared contract suite (commerce-operations.md 4.3): every supplier order
 * connector must pass it. A connector's own spec calls
 * `describeConnectorContract(name, factory)`; the factory returns a fresh
 * connector whose default behaviour accepts orders (a live connector would
 * pass one backed by its fixture server).
 */
export const contractRequest = (n = 1): SupplierOrderRequest => ({
  supplier_order_id: `suord_contract_${n}`,
  order_ref: `order_contract_${n}`,
  currency: "eur",
  destination_country: "NL",
  lines: [
    {
      line_ref: `suoit_${n}_a`,
      supplier_variant_ref: "SKU-A",
      quantity: 2,
      expected_cost_minor: 1000,
    },
    {
      line_ref: `suoit_${n}_b`,
      supplier_variant_ref: "SKU-B",
      quantity: 1,
      expected_cost_minor: 250,
    },
  ],
})

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("expected a rejection")
}

export function describeConnectorContract(
  name: string,
  factory: () => SupplierOrderConnector
) {
  describe(`supplier order connector contract: ${name}`, () => {
    let c: SupplierOrderConnector
    beforeEach(() => {
      c = factory()
    })
    const opts = (key: string) => ({ idempotency_key: key, timeout_ms: 5000 })

    it("declares an id, a kind and every capability as a boolean", () => {
      expect(c.id).toMatch(/^[a-z0-9_-]{1,64}$/)
      expect(["live", "simulation"]).toContain(c.kind)
      expect(Object.keys(c.capabilities).sort()).toEqual(
        [...ORDER_CAPABILITIES].sort()
      )
      for (const v of Object.values(c.capabilities))
        expect(typeof v).toBe("boolean")
    })

    it("throws capability_unsupported for every capability it does not declare", async () => {
      const calls: Record<string, () => Promise<unknown>> = {
        create_order: () => c.createOrder(contractRequest(90), opts("k90")),
        get_order: () => c.getOrder({ external_order_ref: "x" }),
        find_by_idempotency_key: () => c.getOrder({ idempotency_key: "k91" }),
        cancel_order: () => c.cancelOrder({ external_order_ref: "x" }),
        get_fulfilments: () => c.getFulfilments({ external_order_ref: "x" }),
        get_tracking: () => c.getTracking({ external_order_ref: "x" }),
        request_return: () =>
          c.requestReturn({
            external_order_ref: "x",
            lines: [{ supplier_variant_ref: "SKU-A", quantity: 1 }],
            reason_code: "damaged",
          }),
        get_refund_info: () => c.getRefundInfo({ external_order_ref: "x" }),
      }
      for (const cap of ORDER_CAPABILITIES) {
        if (c.capabilities[cap]) continue
        const e = await rejection(calls[cap]())
        expect(e).toBeInstanceOf(SupplierOrderError)
        expect(e).toMatchObject({ code: "capability_unsupported" })
      }
    })

    it("acknowledges an order with a schema-valid ack", async () => {
      if (!c.capabilities.create_order) return
      const ack = await c.createOrder(
        contractRequest(1),
        opts("so:contract1:v1")
      )
      expect(ackSchema.parse(ack)).toEqual(ack)
      expect(ack.currency).toBe("eur")
    })

    it("is idempotent on the key when it supports lookup by key", async () => {
      if (
        !c.capabilities.create_order ||
        !c.capabilities.find_by_idempotency_key
      )
        return
      const a = await c.createOrder(contractRequest(2), opts("so:contract2:v1"))
      const b = await c.createOrder(contractRequest(2), opts("so:contract2:v1"))
      expect(b.external_order_ref).toBe(a.external_order_ref)
      const snap = await c.getOrder({ idempotency_key: "so:contract2:v1" })
      expect(snapshotSchema.parse(snap)).toEqual(snap)
      expect(snap?.external_order_ref).toBe(a.external_order_ref)
      expect(
        await c.getOrder({ idempotency_key: "so:never-sent:v1" })
      ).toBeNull()
    })

    it("reads an order back by reference", async () => {
      if (!c.capabilities.create_order || !c.capabilities.get_order) return
      const ack = await c.createOrder(
        contractRequest(3),
        opts("so:contract3:v1")
      )
      const snap = await c.getOrder({
        external_order_ref: ack.external_order_ref,
      })
      expect(snap?.external_order_ref).toBe(ack.external_order_ref)
      expect(await c.getOrder({ external_order_ref: "unknown-ref" })).toBeNull()
    })

    it("returns schema-valid fulfilments, tracking and cancel answers", async () => {
      if (!c.capabilities.create_order) return
      const ack = await c.createOrder(
        contractRequest(4),
        opts("so:contract4:v1")
      )
      const ref = { external_order_ref: ack.external_order_ref }
      if (c.capabilities.get_fulfilments) {
        for (const f of await c.getFulfilments(ref))
          expect(fulfilmentSchema.parse(f)).toEqual(f)
      }
      if (c.capabilities.get_tracking) {
        for (const t of await c.getTracking(ref))
          expect(trackingSchema.parse(t)).toEqual(t)
      }
      if (c.capabilities.cancel_order) {
        const r = await c.cancelOrder(ref)
        expect(["cancelled", "refused", "unknown"]).toContain(r.outcome)
      }
    })

    it("refuses an invalid request before sending (definitely_not_sent)", async () => {
      if (!c.capabilities.create_order) return
      const bad = { ...contractRequest(5), currency: "EURO" }
      const e = await rejection(c.createOrder(bad, opts("so:contract5:v1")))
      expect(e).toBeInstanceOf(SupplierOrderError)
      expect(e).toMatchObject({
        outcome: "definitely_not_sent",
        retryable: false,
      })
    })
  })
}
