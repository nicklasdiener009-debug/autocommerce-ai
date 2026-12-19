import { routeOrder } from "../../lib/order-ops/routing"
import { prepareCreate } from "../../modules/supplier/registry"
import { toRoutingOffer } from "../../workflows/supplier-orders/sources"
import {
  SYNTHETIC_SUPPLIER_ID,
  seedSyntheticSupplier,
  syntheticCostMinor,
  syntheticSupplierConfig,
  syntheticSupplierEnabled,
} from "../seed-demo-supplier"
import { DEMO_PRODUCTS } from "../demo-catalogue"

describe("synthetic supplier seed (B185-11)", () => {
  it("is off unless the flag is 1", () => {
    expect(syntheticSupplierEnabled({})).toBe(false)
    expect(syntheticSupplierEnabled({ SEED_SYNTHETIC_SUPPLIER: "1" })).toBe(
      true
    )
    expect(syntheticSupplierEnabled({ SEED_SYNTHETIC_SUPPLIER: "0" })).toBe(
      false
    )
  })

  it("config passes the registry schema and holds no secret", () => {
    const c = prepareCreate(syntheticSupplierConfig())
    expect(c.id).toBe(SYNTHETIC_SUPPLIER_ID)
    expect(c.auth).toEqual({ method: "none" })
  })

  it("cost is an integer share of the price", () => {
    expect(syntheticCostMinor(12.95)).toBe("518")
  })

  it("seeds routable offers and is idempotent", async () => {
    const db = {
      supplier: null as any,
      plinks: [] as any[],
      vlinks: [] as any[],
      offers: [] as any[],
    }
    const product = DEMO_PRODUCTS[0]
    const sku = product.variants[0].sku
    const mk = (list: any[], pfx: string) => ({
      list: async (f: any) =>
        list.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v)),
      create: async (r: any) => {
        const row = { id: `${pfx}${list.length}`, ...r }
        list.push(row)
        return row
      },
    })
    const pl = mk(db.plinks, "pl")
    const vl = mk(db.vlinks, "vl")
    const of = mk(db.offers, "of")
    const modules: Record<string, any> = {
      supplier: {
        getSupplier: async () => {
          if (!db.supplier) throw new Error("not_found")
          return db.supplier
        },
        createSupplier: async (c: any) => (db.supplier = prepareCreate(c)),
        setStatus: async (_id: string, s: string) => (db.supplier.status = s),
      },
      supplier_catalogue: {
        listSupplierProductLinks: pl.list,
        createSupplierProductLinks: pl.create,
        listSupplierVariantLinks: vl.list,
        createSupplierVariantLinks: vl.create,
      },
      supplier_offer: {
        listSupplierOffers: of.list,
        createSupplierOffers: of.create,
        updateSupplierOffers: async (r: any) =>
          Object.assign(
            db.offers.find((o) => o.id === r.id),
            r
          ),
      },
      query: {
        graph: async () => ({
          data: [
            {
              id: "prod_1",
              handle: product.handle,
              variants: [{ id: "variant_1", sku }],
            },
          ],
        }),
      },
      logger: { info() {} },
    }
    const container: any = { resolve: (k: string) => modules[k] }
    const counts: Record<string, number> = {}
    const count = (k: string) => (counts[k] = (counts[k] ?? 0) + 1)
    await seedSyntheticSupplier(container, count)
    await seedSyntheticSupplier(container, count)
    expect(counts).toEqual({
      synthetic_supplier: 1,
      synthetic_product_link: 1,
      synthetic_variant_link: 1,
      synthetic_offer: 1,
    })
    expect(db.supplier.status).toBe("active")

    const routing = toRoutingOffer(
      db.vlinks[0],
      db.plinks[0],
      db.offers[0],
      db.supplier,
      1000
    )
    const r = routeOrder({
      order_id: "o1",
      store_id: "sc1",
      destination_country: "NL",
      currency: "eur",
      lines: [{ order_line_id: "l1", variant_id: "variant_1", quantity: 2 }],
      offers: [routing],
      rules: { max_stock_age_s: 86400, allow_split: true },
      now: new Date().toISOString(),
    })
    expect(r.status).toBe("routed")
  })
})
