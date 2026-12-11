import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { containerMeasurementSource, ORDER_FIELDS } from "../medusa"

/** A container whose modules record their calls. */
function container(pages: number[] = [0]) {
  const calls: [string, ...unknown[]][] = []
  const rec =
    (name: string, result: (...a: any[]) => unknown) =>
    async (...a: unknown[]) => {
      calls.push([name, ...a])
      return result(...a)
    }
  let page = 0
  const modules: Record<string, any> = {
    [Modules.REGION]: {
      listRegions: rec("listRegions", () => [
        { id: "reg_nl", currency_code: "EUR", countries: [{ iso_2: "nl" }] },
        { id: "reg_x", currency_code: "eur" },
      ]),
    },
    [Modules.SALES_CHANNEL]: {
      listSalesChannels: rec("listSalesChannels", ({ id }: any) =>
        id === "sc_1" ? [{ id }] : []
      ),
    },
    [ContainerRegistrationKeys.QUERY]: {
      graph: rec("graph", () => ({
        data: Array.from({ length: pages[page++] ?? 0 }, (_, i) => ({
          id: `o${page}_${i}`,
        })),
      })),
    },
    supplier_offer: {
      listSupplierOffers: rec("listSupplierOffers", () => [{ id: "soffer_1" }]),
      listSupplierCostHistories: rec("listSupplierCostHistories", () => [
        { id: "scost_1" },
      ]),
    },
    supplier_catalogue: {
      listSupplierVariantLinks: rec("listSupplierVariantLinks", () => [
        { link_id: "splink_1" },
      ]),
    },
    product_validation: {
      listValidationCostInputs: rec("listValidationCostInputs", (f: any) => [
        { id: `vcost_${f.kind}` },
      ]),
    },
    commerce_analytics: {
      entriesAsOf: rec("entriesAsOf", () => []),
      refundsCheckedUntil: rec("refundsCheckedUntil", () => "2026-10-31"),
      refundsForLines: rec("refundsForLines", () => []),
    },
  }
  return { container: { resolve: (k: string) => modules[k] } as any, calls }
}

describe("containerMeasurementSource", () => {
  it("never asks Medusa for customer data", () => {
    for (const f of ORDER_FIELDS)
      expect(f).not.toMatch(/email|address|customer|phone|name|metadata/)
  })

  it("maps regions and checks the store", async () => {
    const { container: c } = container()
    const s = containerMeasurementSource(c)
    expect(await s.regions()).toEqual([
      { id: "reg_nl", currency_code: "eur", countries: ["nl"] },
      { id: "reg_x", currency_code: "eur", countries: [] },
    ])
    expect(await s.storeExists("sc_1")).toBe(true)
    expect(await s.storeExists("sc_9")).toBe(false)
  })

  it("pages through orders of one store, regions and creation window", async () => {
    const { container: c, calls } = container([100, 3])
    const s = containerMeasurementSource(c)
    const orders = await s.orders({
      store_id: "sc_1",
      region_ids: ["reg_nl"],
      created_from: new Date("2026-09-23T22:00:00Z"),
      created_to: new Date("2026-10-31T23:00:00Z"),
    })
    expect(orders).toHaveLength(103)
    const graphs = calls.filter((x) => x[0] === "graph")
    expect(graphs).toHaveLength(2)
    expect(graphs[1][1]).toEqual({
      entity: "order",
      fields: ORDER_FIELDS,
      filters: {
        sales_channel_id: "sc_1",
        region_id: ["reg_nl"],
        created_at: {
          $gte: "2026-09-23T22:00:00.000Z",
          $lt: "2026-10-31T23:00:00.000Z",
        },
      },
      pagination: { skip: 100, take: 100, order: { id: "ASC" } },
    })
  })

  it("stops with period_too_large above 10,000 order lines, without a result", async () => {
    const calls: string[] = []
    const many = (n: number) =>
      Array.from({ length: 100 }, (_, i) => ({
        id: `o${n}_${i}`,
        items: [{ id: "a" }],
      }))
    let page = 0
    const c = {
      resolve: () => ({
        graph: async () => {
          calls.push("graph")
          return { data: many(page++) }
        },
      }),
    } as any
    await expect(
      containerMeasurementSource(c).orders({
        store_id: "sc_1",
        region_ids: ["reg_nl"],
        created_from: new Date(0),
        created_to: new Date(),
      })
    ).rejects.toMatchObject({ code: "period_too_large", status: 422 })
    // 101 pages of 100 lines: the 101st crosses 10,000 and reading stops.
    expect(calls).toHaveLength(101)
  })

  it("reads offers, links, history, cost inputs and entries", async () => {
    const { container: c, calls } = container()
    const s = containerMeasurementSource(c)
    const many = Array.from({ length: 501 }, (_, i) => `v${i}`)
    expect(await s.offers(many)).toHaveLength(2)
    expect(await s.variantLinks(["variant_1"])).toEqual([
      { link_id: "splink_1" },
    ])
    expect(await s.costHistory(["soffer_1"])).toEqual([{ id: "scost_1" }])
    expect(await s.costInputs(["splink_1"])).toEqual([
      { id: "vcost_payment_fee_bp,payment_fee_fixed_minor" },
      { id: "vcost_shipping_cost_minor" },
    ])
    expect(await s.costInputs([])).toHaveLength(1)
    const at = new Date("2026-12-01T00:00:00Z")
    await s.entriesAsOf("refund_minor", "sc_1", at)
    expect(await s.refundsCheckedUntil("sc_1")).toBe("2026-10-31")
    await s.refundsForLines(["line_1"])
    expect(calls.find((x) => x[0] === "entriesAsOf")).toEqual([
      "entriesAsOf",
      { kind: "refund_minor", store_id: "sc_1", at },
    ])
    expect(calls.filter((x) => x[0] === "listSupplierOffers")).toHaveLength(2)
  })
})
