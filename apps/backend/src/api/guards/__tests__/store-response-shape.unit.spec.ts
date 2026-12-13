import {
  stripInternalStoreFields,
  storeResponseFilter,
} from "../store-response-filter"
import { presentOrder } from "../../store/ac/orders/[order_ref]/status/route"
import { presentShipments } from "../../../lib/order-status/view"
import { returnableLines } from "../../../lib/self-service"

/**
 * B125-02: store responses carry only what the shopper needs. Each test feeds
 * internal fields (ids, supplier data, costs, raw e-mail) and fails when any
 * of them, or any new field, reaches the response.
 */

const SECRET = /secret|sup-|acme|cost|margin|sc_|order_internal|buyer/i

describe("store response filter", () => {
  const product = {
    id: "prod_1",
    title: "Lamp",
    external_id: "acme-feed:SUP-123",
    metadata: {
      ac_import: { source: "acme-feed", external_id: "SUP-123" },
      brand: "Lumo",
    },
    images: [
      { id: "img_1", url: "https://x/y.jpg", metadata: { alt: "Lamp" } },
    ],
    variants: [
      {
        id: "variant_1",
        sku: "LAMP-M",
        metadata: { ac_external_id: "SUP-123-M", AC_Cost: 3 },
        calculated_price: { calculated_amount: 20 },
      },
    ],
  }

  it("drops external_id and ac_* metadata at any depth, keeps the rest", () => {
    const out = stripInternalStoreFields({
      products: [product],
      cart: { items: [{ product, variant: product.variants[0] }] },
    }) as any
    const text = JSON.stringify(out)
    expect(text).not.toMatch(/external_id|ac_|SUP-|acme/i)
    expect(out.products[0].metadata).toEqual({ brand: "Lumo" })
    expect(out.products[0].images[0].metadata).toEqual({ alt: "Lamp" })
    expect(out.products[0].variants[0]).toEqual({
      id: "variant_1",
      sku: "LAMP-M",
      metadata: {},
      calculated_price: { calculated_amount: 20 },
    })
    // The input is not changed (Medusa may reuse it).
    expect(product.external_id).toBe("acme-feed:SUP-123")
  })

  it("leaves null metadata, dates and scalars alone", () => {
    const d = new Date(0)
    expect(stripInternalStoreFields({ metadata: null, at: d, n: 1 })).toEqual({
      metadata: null,
      at: d,
      n: 1,
    })
  })

  it("wraps res.json so the sent body is filtered", () => {
    const sent: unknown[] = []
    const res: any = { json: (b: unknown) => (sent.push(b), res) }
    const next = jest.fn()
    storeResponseFilter({} as any, res, next)
    expect(next).toHaveBeenCalled()
    res.json({ product })
    expect(JSON.stringify(sent[0])).not.toMatch(/external_id|SUP-/)
  })
})

describe("custom store route shapes", () => {
  it("order status: exact order fields, masked e-mail", () => {
    const order = {
      id: "order_internal_1",
      display_id: 7,
      created_at: "2026-12-12T00:00:00.000Z",
      sales_channel_id: "sc_secret",
      email: "buyer@example.test",
      currency_code: "eur",
      subtotal: 20,
      shipping_total: 5,
      tax_total: 4,
      total: 25,
      metadata: { secret: 1 },
      supplier_cost: 3,
      items: [
        {
          id: "ordli_secret",
          title: "Lamp",
          variant_title: "M",
          quantity: 1,
          unit_price: 20,
          total: 20,
          variant_sku: "SUP-1",
          metadata: { ac_external_id: "SUP-1" },
        },
      ],
      shipping_address: {
        first_name: "A",
        last_name: "B",
        city: "Utrecht",
        country_code: "nl",
        address_1: "secret street 1",
        phone: "+31 secret",
      },
      payment_collections: [{ id: "pay_secret" }],
    }
    const p = presentOrder(order)
    expect(Object.keys(p).sort()).toEqual([
      "created_at",
      "currency_code",
      "display_id",
      "email",
      "items",
      "shipping_address",
      "shipping_total",
      "subtotal",
      "tax_total",
      "total",
    ])
    expect(Object.keys(p.items[0]).sort()).toEqual([
      "quantity",
      "title",
      "total",
      "unit_price",
      "variant_title",
    ])
    expect(Object.keys(p.shipping_address).sort()).toEqual([
      "city",
      "country_code",
      "name",
    ])
    expect(p.email).toBe("b***@example.test")
    expect(JSON.stringify(p)).not.toMatch(SECRET)
  })

  it("shipments: carrier and tracking only, no supplier or order ids", () => {
    const rows = presentShipments([
      {
        id: "shp_secret",
        order_id: "order_internal_1",
        supplier_id: "sup-acme",
        supplier_order_ref: "SUP-PO-1",
        cost: 4,
        carrier_code: "postnl",
        tracking_number: "3S123",
        tracking_url: "https://track.example/3S123",
        status: "in_transit",
        estimated_delivery: null,
        delivered_at: null,
      } as any,
    ])
    expect(Object.keys(rows[0]).sort()).toEqual([
      "carrier",
      "delivered_at",
      "estimated_delivery",
      "status",
      "tracking_number",
      "tracking_url",
    ])
    expect(JSON.stringify(rows)).not.toMatch(/secret|acme|SUP-PO|cost/i)
  })

  it("self-service order lines: id, title, quantities only", () => {
    const lines = returnableLines(
      [
        {
          order_line_id: "ordli_1",
          title: "Lamp",
          variant_title: null,
          quantity: 2,
        },
      ],
      []
    )
    expect(Object.keys(lines[0]).sort()).toEqual([
      "order_line_id",
      "quantity",
      "returnable_quantity",
      "title",
      "variant_title",
    ])
  })
})

describe("store response filter edge cases (IR-W2-118 L1, L2)", () => {
  const { stripInternalStoreFields: strip } = jest.requireActual(
    "../store-response-filter"
  ) as typeof import("../store-response-filter")

  it("drops a subtree past the depth limit instead of passing it through", () => {
    let deep: any = { external_id: "sup:1", metadata: { ac_x: 1 } }
    for (let i = 0; i < 40; i++) deep = { child: deep }
    expect(JSON.stringify(strip(deep))).not.toMatch(/sup:1|ac_x/)
  })

  it("filters class instances and toJSON objects like JSON.stringify sees them", () => {
    class Entity {
      external_id = "sup:2"
      metadata = { ac_import: { id: "SUP-2" }, brand: "Lumo" }
      title = "Becher"
    }
    const withToJson = {
      toJSON: () => ({ external_id: "sup:3", title: "Teller" }),
    }
    const out = JSON.stringify(
      strip({ product: new Entity(), other: withToJson, at: new Date(0) })
    )
    expect(out).not.toMatch(/sup:2|sup:3|SUP-2|ac_import/)
    expect(out).toContain("Lumo")
    expect(out).toContain("Teller")
    expect(out).toContain("1970-01-01T00:00:00.000Z")
  })

  it("filters an object whose toJSON returns itself (IR-W2-122 L1)", () => {
    const self: any = { external_id: "sup:4", title: "Glas" }
    self.toJSON = function () {
      return this
    }
    const out = JSON.stringify(strip({ product: self }))
    expect(out).not.toMatch(/sup:4/)
    expect(out).toContain("Glas")
  })

  it("drops a legacy import handle from line-item snapshots (IR-W2-122 L2)", () => {
    const out = strip({
      items: [
        { title: "Becher", product_handle: "imp-acme-feed-sup-77" },
        { title: "Tasse", product_handle: "tasse-1a2b3c4d" },
      ],
    }) as any
    expect(out.items[0].product_handle).toBeNull()
    expect(out.items[1].product_handle).toBe("tasse-1a2b3c4d")
  })
})
