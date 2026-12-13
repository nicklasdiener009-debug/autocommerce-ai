import { collectEvidenceInput } from "../collect"
import {
  buildEvidencePack,
  clean,
  renderEvidenceText,
  type EvidenceInput,
} from "../evidence-pack"
import { GET } from "../../../api/admin/ac/order-ops/[order_id]/dispute-evidence/route"

const NOW = new Date("2026-12-13T10:00:00Z")

function fullInput(): EvidenceInput {
  return {
    order: {
      id: "order_1",
      display_id: 1042,
      store_id: "sc_a",
      created_at: "2026-12-01T09:00:00Z",
      currency_code: "eur",
      total_minor: 4599,
      email: "jan@example.test",
      customer_name: "Jan Jansen",
      shipping_address: {
        address_1: "Damstraat 1",
        postal_code: "1012 AB",
        city: "Amsterdam",
        country_code: "nl",
      },
      items: [{ title: "Lamp", quantity: 2, unit_price_minor: 1800 }],
    },
    payments: [
      {
        id: "pay_1",
        provider_id: "pp_stripe_stripe",
        amount_minor: 4599,
        captured_at: "2026-12-01T09:01:00Z",
        refunds: [{ amount_minor: 500, created_at: "2026-12-05T00:00:00Z" }],
      },
    ],
    invoice: {
      number: "NL-2026-000042",
      issued_at: "2026-12-01T09:02:00Z",
      total_minor: 4599,
      currency_code: "eur",
    },
    shipments: [
      {
        id: "shpm_1",
        carrier_code: "postnl",
        tracking_number: "3SABCD123",
        status: "delivered",
        source: "carrier",
        delivered_at: "2026-12-04T12:00:00Z",
        events: [
          {
            status: "delivered",
            source: "carrier",
            observed_at: "2026-12-04T12:00:00Z",
          },
          {
            status: "in_transit",
            source: "supplier",
            observed_at: "2026-12-02T08:00:00Z",
          },
          {
            status: "lost",
            source: "supplier",
            observed_at: "2026-12-03T08:00:00Z",
            applied: false,
          },
        ],
      },
    ],
    comms: [
      {
        template: "order-shipped",
        status: "sent",
        sent_at: "2026-12-02T08:05:00Z",
      },
      {
        template: "order-confirmation",
        status: "sent",
        sent_at: "2026-12-01T09:03:00Z",
      },
      { template: "order-delivered", status: "failed", sent_at: null },
    ],
    terms: {
      version: "2026-11",
      accepted_at: "2026-12-01T09:00:00Z",
      method: "checkout_checkbox",
    },
    policy_urls: { refund: "https://store.example.test/nl/retourneren" },
    dispute: {
      id: "dp_1",
      reason: "product_not_received",
      due_by: "2026-12-20T23:59:59Z",
    },
  }
}

describe("buildEvidencePack (B139-02)", () => {
  it("builds every section from complete facts with no gaps", () => {
    const p = buildEvidencePack(fullInput(), NOW)
    expect(p.schema).toBe("ac.dispute_evidence.v1")
    expect(p.generated_at).toBe(NOW.toISOString())
    expect(p.gaps).toEqual([])
    expect(Object.values(p.sections).map((s) => s.status)).toEqual(
      Array(7).fill("ok")
    )
    expect(p.sections.order.data).toMatchObject({
      display_id: "1042",
      total: "45.99 EUR",
      total_minor: "4599",
      shipping_address: "Damstraat 1, 1012 AB, Amsterdam, NL",
    })
    expect(p.sections.payment.data[0]).toMatchObject({ refunded_minor: "500" })
    const ship = p.sections.shipping.data[0]
    expect(ship.shipped_at).toBe("2026-12-02T08:00:00.000Z")
    // Not-applied events are left out; the rest are in time order.
    expect((ship.events as any[]).map((e) => e.status)).toEqual([
      "in_transit",
      "delivered",
    ])
    expect(p.sections.delivery_proof.data).toMatchObject({
      delivered_at: "2026-12-04T12:00:00.000Z",
      reported_by: "carrier",
      all_shipments_delivered: true,
    })
    expect(
      (p.sections.customer_comms.data as any[]).map((c) => c.template)
    ).toEqual(["order-confirmation", "order-shipped", "order-delivered"])
    expect(p.dispute).toEqual({
      id: "dp_1",
      reason: "product_not_received",
      due_by: "2026-12-20T23:59:59.000Z",
    })
    expect(p.stripe_evidence).toMatchObject({
      product_description: "2 x Lamp",
      customer_name: "Jan Jansen",
      customer_email_address: "jan@example.test",
      shipping_carrier: "postnl",
      shipping_tracking_number: "3SABCD123",
      shipping_date: "2026-12-02",
      refund_policy: "https://store.example.test/nl/retourneren",
    })
    // Only sent mails count as communication.
    expect(p.stripe_evidence.customer_communication).not.toContain(
      "order-delivered"
    )
    expect(p.stripe_evidence.uncategorized_text).toContain(
      "Invoice NL-2026-000042"
    )
  })

  it("never invents data: missing and not-available sections are listed as gaps", () => {
    const i = fullInput()
    i.payments = []
    i.shipments = []
    i.comms = [{ template: "order-confirmation", status: "failed" }]
    delete i.invoice
    delete i.terms
    i.dispute = null
    const p = buildEvidencePack(i, NOW)
    expect(p.gaps).toEqual([
      "payment:missing",
      "invoice:not_available",
      "shipping:missing",
      "delivery_proof:missing",
      "customer_comms:missing",
      "terms_acceptance:not_available",
    ])
    expect(p.sections.invoice).toEqual({ status: "not_available", data: null })
    expect(p.sections.terms_acceptance).toEqual({
      status: "not_available",
      data: null,
    })
    expect(p.sections.delivery_proof.data).toBeNull()
    expect(p.stripe_evidence.shipping_tracking_number).toBeUndefined()
    expect(p.dispute).toEqual({ id: null, reason: null, due_by: null })

    const j = fullInput()
    j.invoice = null
    j.terms = null
    j.shipments[0].tracking_number = null
    j.shipments[0].status = "in_transit"
    j.shipments[0].delivered_at = null
    expect(buildEvidencePack(j, NOW).gaps).toEqual([
      "invoice:missing",
      "shipping:no_tracking_number",
      "delivery_proof:missing",
      "terms_acceptance:missing",
    ])
  })

  it("contains no PII beyond the order and no mail bodies, tracking URLs or provider data", () => {
    const i = fullInput() as any
    i.order.phone = "+31 6 1234 5678"
    i.order.billing_address = { address_1: "Secret 9" }
    i.order.ip = "203.0.113.9"
    i.shipments[0].tracking_url = "https://track.example.test/?token=abc"
    i.comms[0].body = "Hallo Jan, your secret link https://x/?t=1"
    i.payments[0].data = { client_secret: "pi_123_" + "secret_456" }
    const json = JSON.stringify(buildEvidencePack(i, NOW))
    const text = renderEvidenceText(buildEvidencePack(i, NOW))
    for (const s of [
      "+31",
      "Secret 9",
      "203.0.113.9",
      "token=abc",
      "Hallo Jan",
      "secret_456",
    ]) {
      expect(json).not.toContain(s)
      expect(text).not.toContain(s)
    }
  })

  it("strips control characters and caps lengths so text cannot inject lines", () => {
    expect(clean("a\r\nb\u0000c d")).toBe("a b c d")
    expect(clean("x".repeat(500))).toHaveLength(200)
    const i = fullInput()
    i.order.items[0].title = "Lamp\nstripe_secret: injected"
    i.order.customer_name = "Jan\r\nGaps: none"
    const text = renderEvidenceText(buildEvidencePack(i, NOW))
    expect(text.split("\n").some((l) => l.startsWith("stripe_secret"))).toBe(
      false
    )
    expect(text.split("\n").some((l) => l.startsWith("Gaps: none"))).toBe(false)
  })

  it("formats money by currency exponent and keeps minor units exact", () => {
    const i = fullInput()
    i.order.currency_code = "jpy"
    i.order.total_minor = 4599
    expect(buildEvidencePack(i, NOW).sections.order.data?.total).toBe(
      "4599 JPY"
    )
    i.order.currency_code = "eur"
    i.order.total_minor = 5n
    expect(buildEvidencePack(i, NOW).sections.order.data?.total).toBe(
      "0.05 EUR"
    )
  })

  it("renders a stable plain-text pack", () => {
    const text = renderEvidenceText(buildEvidencePack(fullInput(), NOW))
    expect(text).toContain("Order: 1042 (order_1), store sc_a")
    expect(text).toContain("respond_by=2026-12-20T23:59:59.000Z")
    expect(text).toContain("postnl 3SABCD123 status=delivered")
    expect(text).toContain("== Gaps (add by hand before submitting)\n  none")
    expect(text).toContain("shipping_tracking_number: 3SABCD123")
    expect(text.endsWith("\n")).toBe(true)
  })
})

// ---------------------------------------------------------------- collector + route

const ORDER = {
  id: "order_1",
  display_id: 7,
  created_at: "2026-12-01T09:00:00Z",
  currency_code: "EUR",
  email: "jan@example.test",
  total: 45.99,
  sales_channel_id: "sc_a",
  shipping_address: {
    first_name: "Jan",
    last_name: "Jansen",
    address_1: "Damstraat 1",
    postal_code: "1012 AB",
    city: "Amsterdam",
    country_code: "nl",
    phone: "+31 6 000",
  },
  items: [{ title: "Lamp", quantity: 1, unit_price: { value: "45.99" } }],
  payment_collections: [
    {
      payments: [
        {
          id: "pay_1",
          provider_id: "pp_stripe_stripe",
          amount: "45.99",
          captured_at: "2026-12-01T09:01:00Z",
          refunds: [{ amount: 5, created_at: "2026-12-05T00:00:00Z" }],
        },
      ],
    },
  ],
}

function scope(
  orders: unknown[],
  opts: { channels?: unknown[]; users?: unknown[]; invoices?: unknown[] } = {}
) {
  const calls: Record<string, unknown[]> = {}
  const rec = (k: string, v: unknown) => ((calls[k] ??= []).push(v), v)
  const s = {
    resolve: (k: string): any => {
      if (k === "query")
        return {
          graph: async (q: unknown) => (rec("graph", q), { data: orders }),
        }
      if (k === "supplier_order")
        return {
          listShipments: async (f: unknown) => (
            rec("shipments", f),
            [
              {
                id: "shpm_1",
                carrier_code: "dhl",
                tracking_number: "JD1",
                status: "delivered",
                source: "carrier",
                delivered_at: "2026-12-03T10:00:00Z",
              },
            ]
          ),
          listShipmentStatusEvents: async (f: unknown) => (
            rec("events", f),
            [
              {
                shipment_id: "shpm_1",
                status: "in_transit",
                source: "supplier",
                observed_at: "2026-12-02T10:00:00Z",
                applied: true,
              },
              {
                shipment_id: "shpm_other",
                status: "delivered",
                source: "carrier",
                observed_at: "2026-12-02T10:00:00Z",
                applied: true,
              },
            ]
          ),
        }
      if (k === "ac_notifications")
        return {
          listNotificationDispatches: async (f: unknown, c: unknown) => (
            rec("dispatches", [f, c]),
            [
              {
                template: "order-confirmation",
                status: "sent",
                sent_at: "2026-12-01T09:03:00Z",
              },
            ]
          ),
        }
      if (k === "invoicing")
        return {
          listAcInvoices: async (f: unknown) => (
            rec("invoices", f),
            opts.invoices ?? [
              {
                number_text: "NL-2026-000007",
                issued_at: "2026-12-01T09:02:00Z",
                gross_minor: 4599,
                currency: "eur",
              },
            ]
          ),
        }
      if (k === "sales_channel")
        return {
          listSalesChannels: async () => opts.channels ?? [{ id: "sc_a" }],
        }
      if (k === "user")
        return { listUsers: async () => opts.users ?? [{ id: "user_1" }] }
      throw new Error(`unexpected ${k}`)
    },
  }
  return { s, calls }
}

const MODS = {
  supplierOrder: "supplier_order",
  notifications: "ac_notifications",
}

describe("collectEvidenceInput", () => {
  it("maps Medusa major amounts to exact minor units and scopes every read", async () => {
    const { s, calls } = scope([ORDER])
    const i = await collectEvidenceInput(s, "order_1", "sc_a", MODS)
    expect(i?.order).toMatchObject({
      total_minor: 4599,
      currency_code: "eur",
      customer_name: "Jan Jansen",
      items: [{ title: "Lamp", quantity: 1, unit_price_minor: 4599 }],
    })
    expect((i?.order.shipping_address as any).phone).toBeUndefined()
    expect(i?.payments[0]).toMatchObject({
      amount_minor: 4599,
      refunds: [{ amount_minor: 500 }],
    })
    expect(i?.shipments[0].events).toHaveLength(1)
    expect(i?.comms).toEqual([
      {
        template: "order-confirmation",
        status: "sent",
        sent_at: "2026-12-01T09:03:00Z",
      },
    ])
    expect(i?.invoice).toBeUndefined()
    // no checkout terms record on this order (placed before B138-03)
    expect(i?.terms).toBeNull()
    expect(calls.shipments).toEqual([{ order_id: "order_1", store_id: "sc_a" }])
    expect(calls.events).toEqual([{ shipment_id: ["shpm_1"] }])
    expect((calls.dispatches[0] as any[])[0]).toEqual({ subject_id: "order_1" })
  })

  it("returns null for an unknown order or another store's order, before other reads", async () => {
    for (const orders of [[], [{ ...ORDER, sales_channel_id: "sc_b" }]]) {
      const { s, calls } = scope(orders)
      expect(await collectEvidenceInput(s, "order_1", "sc_a", MODS)).toBeNull()
      expect(calls.shipments).toBeUndefined()
      expect(calls.dispatches).toBeUndefined()
    }
  })

  it("reads the order's invoice (not credit notes) when the invoicing module is given", async () => {
    let { s, calls } = scope([ORDER])
    let i = await collectEvidenceInput(s, "order_1", "sc_a", {
      ...MODS,
      invoicing: "invoicing",
    })
    expect(i?.invoice).toEqual({
      number: "NL-2026-000007",
      issued_at: "2026-12-01T09:02:00Z",
      total_minor: 4599,
      currency_code: "eur",
    })
    expect(calls.invoices).toEqual([
      { order_id: "order_1", store_id: "sc_a", series: "invoice" },
    ])
    ;({ s } = scope([ORDER], { invoices: [] }))
    i = await collectEvidenceInput(s, "order_1", "sc_a", {
      ...MODS,
      invoicing: "invoicing",
    })
    expect(i?.invoice).toBeNull()
  })

  it("passes extra facts (dispute, invoice, terms) through", async () => {
    const { s } = scope([ORDER])
    const i = await collectEvidenceInput(s, "order_1", "sc_a", MODS, {
      terms: null,
      dispute: { id: "dp_9" },
    })
    expect(i?.terms).toBeNull()
    expect(i?.dispute).toEqual({ id: "dp_9" })
  })
})

const res = () => {
  const r: any = { statusCode: 200, body: undefined, headers: {} }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.send = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => ((r.headers[k.toLowerCase()] = v), r)
  return r
}
const req = (
  s: any,
  query: unknown,
  order_id = "order_1",
  auth: unknown = { actor_type: "user", actor_id: "user_1" }
) => ({ params: { order_id }, query, scope: s, auth_context: auth }) as never

describe("GET /admin/ac/order-ops/:order_id/dispute-evidence", () => {
  it("returns the JSON pack, no-store", async () => {
    const r = res()
    await GET(req(scope([ORDER]).s, { store_id: "sc_a" }), r)
    expect(r.statusCode).toBe(200)
    expect(r.headers["cache-control"]).toBe("no-store")
    expect(r.body.schema).toBe("ac.dispute_evidence.v1")
    expect(r.body.gaps).toEqual(["terms_acceptance:missing"])
    expect(r.body.sections.invoice.data).toMatchObject({
      number: "NL-2026-000007",
      total: "45.99 EUR",
    })
  })

  it("returns plain text with format=text", async () => {
    const r = res()
    await GET(req(scope([ORDER]).s, { store_id: "sc_a", format: "text" }), r)
    expect(r.headers["content-type"]).toBe("text/plain; charset=utf-8")
    expect(r.body).toContain("DISPUTE EVIDENCE PACK")
  })

  it("needs a signed-in admin user: API keys get 403 and nothing is read", async () => {
    const { s, calls } = scope([ORDER])
    const r = res()
    await GET(
      req(s, { store_id: "sc_a" }, "order_1", {
        actor_type: "api-key",
        actor_id: "apk_1",
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(calls.graph).toBeUndefined()
  })

  it("answers 400 for bad queries, 404 for bad ids, unknown stores and other stores' orders", async () => {
    for (const q of [
      {},
      { store_id: "sc_a", format: "pdf" },
      { store_id: "sc_a", x: "1" },
    ]) {
      const r = res()
      await GET(req(scope([ORDER]).s, q), r)
      expect(r.statusCode).toBe(400)
    }
    let r = res()
    await GET(req(scope([ORDER]).s, { store_id: "sc_a" }, "../x"), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await GET(req(scope([ORDER], { channels: [] }).s, { store_id: "sc_a" }), r)
    expect([r.statusCode, r.body.code]).toEqual([404, "store_not_found"])
    r = res()
    await GET(
      req(scope([{ ...ORDER, sales_channel_id: "sc_b" }]).s, {
        store_id: "sc_a",
      }),
      r
    )
    expect([r.statusCode, r.body.code]).toEqual([404, "not_found"])
  })
})

describe("terms acceptance record in the evidence pack (B145-03)", () => {
  const terms = {
    version: "2026-12",
    accepted_at: "2026-12-01T08:59:30.000Z",
    locale: "nl-NL",
  }
  it("reads the checkout record from order metadata: version, time, locale", async () => {
    const { s } = scope([{ ...ORDER, metadata: { other: 1, ac_terms: terms } }])
    const i = await collectEvidenceInput(s, "order_1", "sc_a", MODS)
    expect(i?.terms).toEqual({ ...terms, method: "checkout_start" })
    const p = buildEvidencePack(i!)
    expect(p.sections.terms_acceptance).toEqual({
      status: "ok",
      data: {
        version: "2026-12",
        accepted_at: "2026-12-01T08:59:30.000Z",
        method: "checkout_start",
        locale: "nl-NL",
      },
    })
    expect(p.gaps).not.toContain("terms_acceptance:missing")
    expect(p.stripe_evidence.uncategorized_text).toContain(
      "Terms 2026-12 accepted 2026-12-01T08:59:30.000Z (nl-NL)."
    )
    expect(renderEvidenceText(p)).toContain(
      "version 2026-12 accepted 2026-12-01T08:59:30.000Z via checkout_start locale nl-NL"
    )
  })

  it("a malformed or partial record is missing, never invented", async () => {
    for (const ac_terms of [
      { version: "2026-12" },
      { version: "", accepted_at: terms.accepted_at },
      { ...terms, accepted_at: "not a date" },
      "2026-12",
      null,
    ]) {
      const { s } = scope([{ ...ORDER, metadata: { ac_terms } }])
      const i = await collectEvidenceInput(s, "order_1", "sc_a", MODS)
      expect(i?.terms).toBeNull()
      expect(buildEvidencePack(i!).gaps).toContain("terms_acceptance:missing")
    }
  })

  it("an unversioned record is kept and flagged as a gap", async () => {
    const { s } = scope([
      {
        ...ORDER,
        metadata: { ac_terms: { ...terms, version: "unversioned" } },
      },
    ])
    const p = buildEvidencePack(
      (await collectEvidenceInput(s, "order_1", "sc_a", MODS))!
    )
    expect(p.sections.terms_acceptance.status).toBe("ok")
    expect(p.gaps).toContain("terms_acceptance:unversioned")
  })

  it("an explicit terms fact from a later module still wins", async () => {
    const { s } = scope([{ ...ORDER, metadata: { ac_terms: terms } }])
    const i = await collectEvidenceInput(s, "order_1", "sc_a", MODS, {
      terms: null,
    })
    expect(i?.terms).toBeNull()
  })
})
