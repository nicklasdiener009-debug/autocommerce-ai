import { checkTrackingUrl, isCarrierCode } from "../carriers"
import {
  SupplierOrderError,
  capabilityUnsupported,
  isSupplierOrderError,
} from "../errors"
import { requestHash } from "../hash"
import {
  NO_CONNECTORS,
  defaultConnectorRegistry,
  resolveConnectors,
  sharedSimulationConnector,
  singleConnectorRegistry,
  SUPPLIER_ORDER_CONNECTORS_KEY,
} from "../registry"
import { ackSchema, parseResponse } from "../schemas"
import { SimulationSupplierOrderConnector } from "../simulation"
import type { SupplierOrderConnector } from "../types"
import {
  contractRequest,
  describeConnectorContract,
} from "./connector-contract"

const fixedNow = () => new Date("2026-12-11T12:00:00.000Z")
const sim = (
  o: ConstructorParameters<typeof SimulationSupplierOrderConnector>[0] = {}
) => new SimulationSupplierOrderConnector({ now: fixedNow, ...o })
const opts = (key: string) => ({ idempotency_key: key, timeout_ms: 1000 })

async function failure(p: Promise<unknown>): Promise<SupplierOrderError> {
  try {
    await p
  } catch (e) {
    return e as SupplierOrderError
  }
  throw new Error("did not throw")
}

describeConnectorContract("simulation", () => sim())

/** A connector without capabilities proves the contract's unsupported path. */
describeConnectorContract(
  "capability-less stub",
  (): SupplierOrderConnector => {
    const no = (cap: string) => async () => {
      throw capabilityUnsupported(cap)
    }
    return {
      id: "stub",
      kind: "simulation",
      capabilities: {
        create_order: false,
        get_order: false,
        find_by_idempotency_key: false,
        cancel_order: false,
        get_fulfilments: false,
        get_tracking: false,
        request_return: false,
        get_refund_info: false,
      },
      createOrder: no("create_order"),
      getOrder: no("get_order"),
      cancelOrder: no("cancel_order"),
      getFulfilments: no("get_fulfilments"),
      getTracking: no("get_tracking"),
      requestReturn: no("request_return"),
      getRefundInfo: no("get_refund_info"),
    }
  }
)

describe("simulation scenarios", () => {
  it("accept: ack, full fulfilment in transit, labelled simulation", async () => {
    const c = sim()
    expect(c.kind).toBe("simulation")
    const ack = await c.createOrder(contractRequest(1), opts("k1"))
    expect(ack).toEqual({
      external_order_ref: expect.stringMatching(/^sim-[0-9a-f]{20}$/),
      status: "accepted",
      confirmed_cost_minor: 1250,
      currency: "eur",
      accepted_at: "2026-12-11T12:00:00.000Z",
    })
    const [f] = await c.getFulfilments({
      external_order_ref: ack.external_order_ref,
    })
    expect(f.lines).toEqual([
      { supplier_variant_ref: "SKU-A", quantity: 2 },
      { supplier_variant_ref: "SKU-B", quantity: 1 },
    ])
    expect(f).toMatchObject({ carrier_code: "simulation", tracking_url: null })
    const [t] = await c.getTracking({
      external_order_ref: ack.external_order_ref,
    })
    expect(t).toMatchObject({
      status: "in_transit",
      external_shipment_ref: f.external_shipment_ref,
    })
    expect(c.sendCount("k1")).toBe(1)
    expect(c.orderCount()).toBe(1)
  })

  it("reject: rejected, not retryable, nothing stored", async () => {
    const c = sim()
    c.script("suord_contract_1", "reject")
    const e = await failure(c.createOrder(contractRequest(1), opts("k1")))
    expect(e).toMatchObject({
      code: "supplier_rejected",
      outcome: "rejected",
      retryable: false,
    })
    expect(await c.getOrder({ idempotency_key: "k1" })).toBeNull()
  })

  it("timeout_before_send: definitely_not_sent, retryable, never reached the supplier", async () => {
    const c = sim({ defaultScenario: "timeout_before_send" })
    const e = await failure(c.createOrder(contractRequest(1), opts("k1")))
    expect(e).toMatchObject({ outcome: "definitely_not_sent", retryable: true })
    expect(c.sendCount("k1")).toBe(0)
    expect(await c.getOrder({ idempotency_key: "k1" })).toBeNull()
  })

  it("timeout_after_accept: maybe_sent, but the order exists by key; a repeat returns it", async () => {
    const c = sim()
    c.script("suord_contract_1", "timeout_after_accept")
    const e = await failure(c.createOrder(contractRequest(1), opts("k1")))
    expect(e).toMatchObject({ outcome: "maybe_sent", retryable: false })
    const snap = await c.getOrder({ idempotency_key: "k1" })
    expect(snap).toMatchObject({
      status: "accepted",
      confirmed_cost_minor: 1250,
    })
    const again = await c.createOrder(contractRequest(1), opts("k1"))
    expect(again.external_order_ref).toBe(snap?.external_order_ref)
    expect(c.orderCount()).toBe(1)
  })

  it("invalid_response: schema failure, but the supplier holds the order", async () => {
    const c = sim()
    c.script("suord_contract_1", "invalid_response")
    const e = await failure(c.createOrder(contractRequest(1), opts("k1")))
    expect(e).toMatchObject({
      code: "invalid_response",
      outcome: "invalid_response",
    })
    expect(await c.getOrder({ idempotency_key: "k1" })).not.toBeNull()
  })

  it("partial_shipment: only half of the first line ships", async () => {
    const c = sim({ defaultScenario: "partial_shipment" })
    const ack = await c.createOrder(contractRequest(1), opts("k1"))
    const fs = await c.getFulfilments({
      external_order_ref: ack.external_order_ref,
    })
    expect(fs).toHaveLength(1)
    expect(fs[0].lines).toEqual([
      { supplier_variant_ref: "SKU-A", quantity: 1 },
    ])
  })

  it("partial_shipment of a single unit ships nothing", async () => {
    const c = sim({ defaultScenario: "partial_shipment" })
    const req = { ...contractRequest(2), lines: [contractRequest(2).lines[1]] }
    const ack = await c.createOrder(req, opts("k2"))
    expect(
      await c.getFulfilments({ external_order_ref: ack.external_order_ref })
    ).toEqual([])
  })

  it("cancel_refused: refused; other orders cancel and then ship nothing", async () => {
    const c = sim()
    c.script("suord_contract_1", "cancel_refused")
    const a = await c.createOrder(contractRequest(1), opts("k1"))
    expect(
      await c.cancelOrder({ external_order_ref: a.external_order_ref })
    ).toEqual({ outcome: "refused" })
    const b = await c.createOrder(contractRequest(2), opts("k2"))
    expect(
      await c.cancelOrder({ external_order_ref: b.external_order_ref })
    ).toEqual({ outcome: "cancelled" })
    expect(
      await c.getOrder({ external_order_ref: b.external_order_ref })
    ).toMatchObject({ status: "cancelled" })
    expect(
      await c.getFulfilments({ external_order_ref: b.external_order_ref })
    ).toEqual([])
    expect(await c.cancelOrder({ external_order_ref: "nope" })).toEqual({
      outcome: "unknown",
    })
  })

  it("lost_parcel: everything ships, tracking says lost", async () => {
    const c = sim({ defaultScenario: "lost_parcel" })
    const ack = await c.createOrder(contractRequest(1), opts("k1"))
    const [t] = await c.getTracking({
      external_order_ref: ack.external_order_ref,
    })
    expect(t).toMatchObject({ status: "lost", raw_code: "sim.lost" })
  })

  it("returns, refunds, unknown refs and latency", async () => {
    const c = sim({ latencyMs: 1 })
    c.setDefaultScenario("accept")
    const ack = await c.createOrder(contractRequest(1), opts("k1"))
    const lines = [{ supplier_variant_ref: "SKU-A", quantity: 1 }]
    expect(
      await c.requestReturn({
        external_order_ref: ack.external_order_ref,
        lines,
        reason_code: "damaged",
      })
    ).toMatchObject({ status: "requested" })
    expect(
      await c.requestReturn({
        external_order_ref: "nope",
        lines,
        reason_code: "damaged",
      })
    ).toMatchObject({
      status: "refused",
    })
    expect(
      await c.getRefundInfo({ external_order_ref: ack.external_order_ref })
    ).toEqual([])
    expect(await c.getTracking({ external_order_ref: "nope" })).toEqual([])
    expect(await c.getOrder({})).toBeNull()
  })

  it("uses the real clock when none is given", async () => {
    const c = new SimulationSupplierOrderConnector()
    const ack = await c.createOrder(contractRequest(1), opts("k1"))
    expect(Date.parse(ack.accepted_at)).not.toBeNaN()
    expect(c.id).toBe("simulation")
  })
})

describe("carrier allow-list", () => {
  it.each([
    ["postnl", "https://jouw.postnl.nl/track-and-trace/3SABC123"],
    ["dhl", "https://www.dhl.com/nl-en/home/tracking.html?tracking-id=1234"],
    ["ups", "https://www.ups.com:443/track?tracknum=1Z999"],
  ])("accepts %s %s", (carrier, url) => {
    expect(checkTrackingUrl(carrier, url)).toMatchObject({ ok: true })
  })

  it.each([
    ["postnl", "http://jouw.postnl.nl/x", "not_https"],
    ["postnl", "https://user:pw@jouw.postnl.nl/x", "credentials"],
    ["postnl", "https://jouw.postnl.nl:8443/x", "port"],
    ["postnl", "https://jouw.postnl.nl.evil.example/x", "host_not_allowed"],
    ["postnl", "https://evil.example/?u=jouw.postnl.nl", "host_not_allowed"],
    ["dhl", "https://jouw.postnl.nl/x", "host_not_allowed"],
    ["postnl", "javascript:alert(1)", "not_https"],
    ["postnl", "not a url", "malformed"],
    ["fedex", "https://www.fedex.com/x", "unknown_carrier"],
    [null, "https://jouw.postnl.nl/x", "unknown_carrier"],
    ["simulation", "https://anything.example/x", "host_not_allowed"],
    ["postnl", `https://jouw.postnl.nl/${"a".repeat(2050)}`, "too_long"],
    ["toString", "https://jouw.postnl.nl/x", "unknown_carrier"],
  ])("rejects %s %s (%s)", (carrier, url, reason) => {
    expect(checkTrackingUrl(carrier as string | null, url)).toEqual({
      ok: false,
      reason,
    })
  })

  it("knows its carrier codes only", () => {
    expect(isCarrierCode("dpd")).toBe(true)
    expect(isCarrierCode("__proto__")).toBe(false)
    expect(isCarrierCode(3)).toBe(false)
  })
})

describe("request hash", () => {
  it("is stable under line order and changes with any sent field", () => {
    const r = contractRequest(1)
    const h = requestHash(r)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(requestHash({ ...r, lines: [...r.lines].reverse() })).toBe(h)
    expect(requestHash({ ...r, currency: "usd" })).not.toBe(h)
    expect(requestHash({ ...r, destination_country: "DE" })).not.toBe(h)
    expect(
      requestHash({ ...r, lines: [{ ...r.lines[0], quantity: 3 }, r.lines[1]] })
    ).not.toBe(h)
  })
})

describe("schemas and errors", () => {
  it("parseResponse passes valid data and turns anything else into invalid_response", () => {
    const ack = {
      external_order_ref: "R-1",
      status: "accepted",
      confirmed_cost_minor: 5,
      currency: "eur",
      accepted_at: "2026-12-11T12:00:00Z",
    }
    expect(parseResponse(ackSchema, ack)).toEqual(ack)
    for (const bad of [
      { ...ack, confirmed_cost_minor: 1.5 },
      { ...ack, confirmed_cost_minor: -1 },
      { ...ack, currency: "EUR" },
      { ...ack, external_order_ref: "<script>" },
      { ...ack, extra: true },
      { ...ack, accepted_at: "yesterday" },
    ]) {
      expect(() => parseResponse(ackSchema, bad)).toThrow(SupplierOrderError)
    }
  })

  it("recognises its errors", () => {
    expect(
      isSupplierOrderError(new SupplierOrderError("x", "maybe_sent", false))
    ).toBe(true)
    expect(isSupplierOrderError(new Error("x"))).toBe(false)
    expect(new SupplierOrderError("x", "rejected", false).message).toBe("x")
  })
})

describe("connector registry", () => {
  it("defaults to one shared simulation connector outside production", () => {
    const r = defaultConnectorRegistry({ AC_ENVIRONMENT: "test" })
    expect(r.forSupplier("any")).toBe(sharedSimulationConnector())
    expect(r.byId("simulation")).toBe(sharedSimulationConnector())
    expect(r.byId("other")).toBeNull()
  })

  it("has no connector in production or an unknown environment", () => {
    for (const env of [
      { AC_ENVIRONMENT: "production" },
      { AC_ENVIRONMENT: "prod" },
      { NODE_ENV: "production" },
    ]) {
      const r = defaultConnectorRegistry(env)
      expect(r.forSupplier("any")).toBeNull()
      expect(r.byId("simulation")).toBeNull()
    }
    expect(NO_CONNECTORS.byId("x")).toBeNull()
  })

  it("resolves a registered registry, else the default", () => {
    const mine = singleConnectorRegistry(sim({ id: "mine" }))
    expect(
      resolveConnectors({
        resolve: (k) =>
          k === SUPPLIER_ORDER_CONNECTORS_KEY ? mine : undefined,
      })
    ).toBe(mine)
    const fallback = resolveConnectors({
      resolve: () => {
        throw new Error("not registered")
      },
    })
    expect(fallback.forSupplier("x")?.kind).toBe("simulation")
    expect(
      resolveConnectors({ resolve: () => ({ nope: true }) }).forSupplier("x")
        ?.kind
    ).toBe("simulation")
  })
})
