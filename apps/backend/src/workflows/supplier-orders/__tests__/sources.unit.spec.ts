import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  RecordingExceptionPort,
  EXCEPTION_PORT_KEY,
} from "../../../lib/ops/exception-port"
import { SUPPLIER_MODULE } from "../../../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import {
  ORDER_FACTS_KEY,
  ROUTING_OFFERS_KEY,
  medusaOrderFacts,
  medusaRoutingOffers,
  paymentVerdict,
  resolveOrderFacts,
  resolveRoutingOffers,
  routingRules,
  toRoutingOffer,
} from "../sources"
import {
  emitEvents,
  openExceptions,
  resolveExceptionPort,
  settle,
} from "../steps"

const PROVIDER = "pp_stripe-checkout_stripe-checkout"
const paid = (over: Record<string, unknown> = {}) => ({
  total: 25,
  payment_collections: [
    {
      payments: [
        {
          provider_id: PROVIDER,
          captured_at: "2026-12-11T00:00:00Z",
          captures: [{ amount: 25 }],
          refunds: [],
          ...over,
        },
      ],
    },
  ],
})

const container = (map: Record<string, unknown>) => ({
  resolve: (k: string) => {
    if (!(k in map)) throw new Error(`not registered: ${k}`)
    return map[k]
  },
})

describe("payment precondition", () => {
  it("refuses a cancelled order even when it is paid", () => {
    expect(paymentVerdict({ ...paid(), status: "canceled" })).toEqual({
      verified: false,
      reason: "order_cancelled",
    })
    expect(
      paymentVerdict({ ...paid(), canceled_at: "2026-12-11T00:00:00Z" })
    ).toEqual({ verified: false, reason: "order_cancelled" })
    expect(paymentVerdict({ ...paid(), status: "pending" })).toMatchObject({
      verified: true,
    })
  })

  it("accepts captured Stripe payments covering the total", () => {
    expect(paymentVerdict(paid())).toEqual({
      verified: true,
      reason: "captured",
    })
    expect(paymentVerdict({ ...paid(), total: { numeric: 25 } })).toMatchObject(
      { verified: true }
    )
    expect(
      paymentVerdict({
        total: 25,
        payment_collections: [
          {
            payments: [
              {
                provider_id: PROVIDER,
                captured_at: "x",
                captures: [{ amount: 10 }, { amount: 15 }],
              },
            ],
          },
        ],
      })
    ).toMatchObject({ verified: true })
  })

  it.each([
    ["no capture", paid({ captured_at: null }), "not_captured"],
    [
      "other provider",
      paid({ provider_id: "pp_system_default" }),
      "not_captured",
    ],
    [
      "cancelled payment",
      paid({ canceled_at: "2026-12-11T00:00:00Z" }),
      "not_captured",
    ],
    [
      "partial capture",
      paid({ captures: [{ amount: 24.99 }] }),
      "captured_below_total",
    ],
    ["refunded", paid({ refunds: [{ amount: 0.01 }] }), "captured_below_total"],
    ["empty captures", paid({ captures: [] }), "not_captured"],
    ["zero total", { ...paid(), total: 0 }, "order_total_missing"],
    ["unreadable total", { ...paid(), total: "abc" }, "order_total_unreadable"],
    [
      "unreadable capture",
      paid({ captures: [{ amount: "x" }] }),
      "payment_unreadable",
    ],
    ["no collections", { total: 5 }, "not_captured"],
  ])("refuses %s", (_name, order, reason) => {
    expect(paymentVerdict(order)).toEqual({ verified: false, reason })
  })
})

describe("order facts", () => {
  const order = {
    id: "order_1",
    currency_code: "EUR",
    sales_channel_id: "sc_1",
    shipping_address: { country_code: "nl" },
    items: [
      { id: "item_1", variant_id: "var_1", quantity: 2 },
      { id: "item_2", variant_id: null, quantity: 1 },
    ],
    ...paid(),
  }
  const query = (data: any[]) => ({ graph: jest.fn(async () => ({ data })) })

  it("reads the Medusa order: store key, currency, destination, lines and payment", async () => {
    const q = query([order])
    const facts = await medusaOrderFacts(
      container({ [ContainerRegistrationKeys.QUERY]: q })
    ).read("order_1")
    expect(facts).toEqual({
      order_id: "order_1",
      store_id: "sc_1",
      currency: "eur",
      destination_country: "NL",
      lines: [{ order_line_id: "item_1", variant_id: "var_1", quantity: 2 }],
      payment: { verified: true, reason: "captured" },
    })
    expect((q.graph.mock.calls[0] as any)[0]).toMatchObject({
      entity: "order",
      filters: { id: "order_1" },
    })
    expect((q.graph.mock.calls[0] as any)[0].fields).toEqual(
      expect.arrayContaining(["status", "canceled_at"])
    )
  })

  it("returns null for an unknown order and tolerates missing parts", async () => {
    expect(
      await medusaOrderFacts(
        container({ [ContainerRegistrationKeys.QUERY]: query([]) })
      ).read("x")
    ).toBeNull()
    const bare = await medusaOrderFacts(
      container({
        [ContainerRegistrationKeys.QUERY]: query([
          { id: "o", shipping_address: { country_code: "Netherlands" } },
        ]),
      })
    ).read("o")
    expect(bare).toMatchObject({
      store_id: null,
      currency: "",
      destination_country: null,
      lines: [],
      payment: { verified: false },
    })
  })

  it("resolves a registered source, else the Medusa default", async () => {
    const mine = { read: async () => null }
    expect(resolveOrderFacts(container({ [ORDER_FACTS_KEY]: mine }))).toBe(mine)
    expect(
      typeof resolveOrderFacts(container({ [ORDER_FACTS_KEY]: { nope: 1 } }))
        .read
    ).toBe("function")
    const offers = { offersFor: async () => [] }
    expect(
      resolveRoutingOffers(container({ [ROUTING_OFFERS_KEY]: offers }))
    ).toBe(offers)
    expect(typeof resolveRoutingOffers(container({})).offersFor).toBe(
      "function"
    )
  })
})

describe("routing offers from the supplier modules", () => {
  const link = {
    variant_id: "var_1",
    supplier_id: "sup_1",
    external_variant_id: "EXT-1",
    link_id: "splink_1",
  }
  const offer = {
    supplier_id: "sup_1",
    external_variant_id: "EXT-1",
    stock_state: "in_stock",
    stock_observed_at: "2026-12-11T10:00:00.000Z",
    stock_stale: false,
    cost_status: "valid",
    cost_currency: "EUR",
    cost_amount_minor: "1200",
    cost_baseline_currency: "EUR",
    cost_baseline_amount_minor: "1100",
  }
  const supplier = { id: "sup_1", status: "active", markets: ["nl", "DE"] }

  it("maps an offer to the routing contract", () => {
    expect(
      toRoutingOffer(link, { quarantine: null }, offer, supplier, 1000)
    ).toEqual({
      variant_id: "var_1",
      supplier_id: "sup_1",
      supplier_variant_ref: "EXT-1",
      supplier_active: true,
      link_quarantined: false,
      sellable: "in_stock",
      stock_observed_at: "2026-12-11T10:00:00.000Z",
      cost_minor: 1200,
      cost_currency: "eur",
      approved_cost_minor: 1100,
      cost_alert_threshold_bp: 1000,
      ships_to: ["NL", "DE"],
      reliability_bp: null,
      preferred: false,
    })
  })

  it("maps unknowns to unknown, never to eligible", () => {
    const m = toRoutingOffer(
      link,
      { quarantine: ["gtin_invalid"] },
      {
        ...offer,
        stock_state: "backordered",
        stock_stale: true,
        cost_status: "stale",
        cost_baseline_currency: "USD",
      },
      { status: "paused", markets: "NL" },
      500
    )
    expect(m).toMatchObject({
      supplier_active: false,
      link_quarantined: true,
      sellable: "out_of_stock",
      stock_observed_at: "1970-01-01T00:00:00.000Z",
      cost_minor: null,
      cost_currency: null,
      approved_cost_minor: null,
      ships_to: null,
    })
    const none = toRoutingOffer(link, undefined, undefined, undefined, 0)
    expect(none).toMatchObject({
      sellable: "unknown",
      stock_observed_at: null,
      cost_minor: null,
      ships_to: null,
      link_quarantined: false,
    })
    expect(
      toRoutingOffer(
        link,
        { quarantine: {} },
        { ...offer, cost_amount_minor: "1.5" },
        supplier,
        0
      )
    ).toMatchObject({
      link_quarantined: false,
      cost_minor: null,
    })
    expect(
      toRoutingOffer(link, { quarantine: { code: "x" } }, offer, supplier, 0)
        .link_quarantined
    ).toBe(true)
    expect(
      toRoutingOffer(link, { quarantine: "x" }, offer, supplier, 0)
        .link_quarantined
    ).toBe(true)
  })

  it("reads links, product links, offers and suppliers", async () => {
    const catalogue = {
      listSupplierVariantLinks: jest.fn(async () => [link]),
      listSupplierProductLinks: jest.fn(async () => [
        { id: "splink_1", quarantine: null },
      ]),
    }
    const c = container({
      [SUPPLIER_CATALOGUE_MODULE]: catalogue,
      [SUPPLIER_OFFER_MODULE]: { listSupplierOffers: async () => [offer] },
      [SUPPLIER_MODULE]: { listSuppliers: async () => [supplier] },
    })
    const offers = await medusaRoutingOffers(c).offersFor(["var_1"])
    expect(offers).toHaveLength(1)
    expect(offers[0]).toMatchObject({
      supplier_id: "sup_1",
      cost_minor: 1200,
      approved_cost_minor: 1100,
    })
    expect(await medusaRoutingOffers(c).offersFor([])).toEqual([])
    catalogue.listSupplierVariantLinks.mockResolvedValueOnce([])
    expect(await medusaRoutingOffers(c).offersFor(["var_2"])).toEqual([])
  })

  it("reads routing rules from the environment with safe defaults", () => {
    expect(routingRules({})).toEqual({
      max_stock_age_s: 86400,
      allow_split: true,
      cost_alert_threshold_bp: 1000,
    })
    expect(
      routingRules({
        SUPPLIER_ORDER_MAX_STOCK_AGE_S: "3600",
        SUPPLIER_ORDER_ALLOW_SPLIT: "false",
        SUPPLIER_ORDER_COST_ALERT_BP: "250",
      })
    ).toEqual({
      max_stock_age_s: 3600,
      allow_split: false,
      cost_alert_threshold_bp: 250,
    })
    expect(
      routingRules({
        SUPPLIER_ORDER_MAX_STOCK_AGE_S: "5",
        SUPPLIER_ORDER_COST_ALERT_BP: "abc",
      })
    ).toMatchObject({
      max_stock_age_s: 86400,
      cost_alert_threshold_bp: 1000,
    })
  })
})

describe("shared steps", () => {
  const ev = { type: "ac.supplier_order.created", event_id: "acevt_1" } as any
  const logger = { warn: jest.fn() }

  it("emits events and logs a failed emit by type and id only", async () => {
    const bus = { emit: jest.fn(async () => undefined) }
    await emitEvents(container({ [Modules.EVENT_BUS]: bus }), [ev])
    expect(bus.emit).toHaveBeenCalledWith({ name: ev.type, data: ev })
    bus.emit.mockRejectedValueOnce(new Error("down"))
    await emitEvents(
      container({
        [Modules.EVENT_BUS]: bus,
        [ContainerRegistrationKeys.LOGGER]: logger,
      }),
      [ev]
    )
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.stringContaining("event.emit_failed")
    )
    await emitEvents(
      container({ [ContainerRegistrationKeys.LOGGER]: logger }),
      [ev]
    )
    await emitEvents(container({}), [ev])
    await emitEvents(container({}), [])
  })

  const req = {
    kind: "governance_denied" as const,
    reason_code: "governance_denied",
    supplier_order_id: "suord_1",
    order_id: "order_1",
    store_id: "store_a",
  }

  it("opens exceptions through the bound port", async () => {
    const port = new RecordingExceptionPort()
    await openExceptions(container({ [EXCEPTION_PORT_KEY]: port }), [
      req,
      { ...req, kind: "shipment_delayed", supplier_order_id: "" },
    ])
    expect(port.opened).toEqual([
      expect.objectContaining({
        kind: "governance_denied",
        severity: "medium",
        subject_type: "supplier_order",
        subject_id: "suord_1",
        dedupe_key: "governance_denied:suord_1:governance_denied",
      }),
      expect.objectContaining({
        kind: "shipment_delayed",
        subject_type: "order",
        subject_id: "order_1",
      }),
    ])
    expect(
      resolveExceptionPort(container({ [EXCEPTION_PORT_KEY]: { nope: true } }))
    ).toBeNull()
  })

  it("fails closed: no port or a failing port records a pending exception", async () => {
    const recordPendingException = jest.fn(async () => undefined)
    const so = { recordPendingException }
    await openExceptions(
      container({
        [SUPPLIER_ORDER_MODULE]: so,
        [ContainerRegistrationKeys.LOGGER]: logger,
      }),
      [req]
    )
    expect(recordPendingException).toHaveBeenLastCalledWith(
      expect.objectContaining({
        reason: "no_exception_port",
        supplier_order_id: "suord_1",
      })
    )
    const failing = {
      open: async () => {
        throw new Error("db down")
      },
    }
    await openExceptions(
      container({ [SUPPLIER_ORDER_MODULE]: so, [EXCEPTION_PORT_KEY]: failing }),
      [req, { ...req, supplier_order_id: "" }]
    )
    expect(recordPendingException).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: "exception_port_failed" })
    )
    expect(recordPendingException).toHaveBeenCalledTimes(2)
    await openExceptions(container({}), [])
  })

  it("settle tolerates anything", async () => {
    await settle(container({}), undefined)
    await settle(container({}), new Error("x"))
  })
})
