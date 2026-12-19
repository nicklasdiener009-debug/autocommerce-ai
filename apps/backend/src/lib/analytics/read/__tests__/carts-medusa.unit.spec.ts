import {
  CartReadTooLarge,
  MAX_CART_ROWS,
  cartCountsWiring,
  containerCartCountPorts,
} from "../carts-medusa"
import { STORE_LAUNCH_MODULE } from "../../../../modules/store-launch"

function container(
  graph: jest.Mock,
  store: any = { getStore: jest.fn(), findStoreByChannel: jest.fn() }
) {
  return {
    resolve: (k: string) => (k === STORE_LAUNCH_MODULE ? store : { graph }),
  } as any
}
const rows = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `c${from + i}` }))
const range = {
  created_from: new Date("2026-12-01T00:00:00Z"),
  created_to: new Date("2026-12-02T00:00:00Z"),
}

describe("containerCartCountPorts", () => {
  it("pages 200 at a time until a short page and includes soft-deleted lines", async () => {
    const graph = jest
      .fn()
      .mockResolvedValueOnce({ data: rows(200) })
      .mockResolvedValueOnce({ data: rows(5, 200) })
    const out = await containerCartCountPorts(container(graph)).carts({
      sales_channel_id: "sc_1",
      ...range,
    } as any)
    expect(out).toHaveLength(205)
    expect(graph.mock.calls[0][0]).toMatchObject({
      entity: "cart",
      withDeleted: true,
      pagination: { skip: 0, take: 200 },
      filters: {
        sales_channel_id: "sc_1",
        created_at: {
          $gte: range.created_from.toISOString(),
          $lt: range.created_to.toISOString(),
        },
      },
    })
    expect(graph.mock.calls[1][0].pagination.skip).toBe(200)
  })
  it("filters by product ids only when given", async () => {
    const graph = jest.fn(async (..._a: any[]) => ({ data: [] }))
    const ports = containerCartCountPorts(container(graph))
    await ports.carts({
      sales_channel_id: "sc_1",
      product_ids: ["p1"],
      ...range,
    } as any)
    await ports.carts({ sales_channel_id: "sc_1", ...range } as any)
    expect(graph.mock.calls[0][0].filters.items).toEqual({ product_id: ["p1"] })
    expect("items" in graph.mock.calls[1][0].filters).toBe(false)
  })
  it("refuses more than MAX_CART_ROWS with a coded error", async () => {
    const graph = jest.fn(async (..._a: any[]) => ({ data: rows(200) }))
    const p = containerCartCountPorts(container(graph)).carts({
      sales_channel_id: "sc_1",
      ...range,
    } as any)
    await expect(p).rejects.toBeInstanceOf(CartReadTooLarge)
    await expect(p).rejects.toMatchObject({ code: "cart_read_too_large" })
    expect(graph.mock.calls.length).toBe(Math.floor(MAX_CART_ROWS / 200) + 1)
  })
  it("currentCarts and orderAccess read in chunks of 500 without deleted rows", async () => {
    const graph = jest.fn(async (..._a: any[]) => ({ data: [] }))
    const ports = containerCartCountPorts(container(graph))
    const ids = Array.from({ length: 1001 }, (_, i) => `c${i}`)
    await ports.currentCarts(ids)
    expect(graph).toHaveBeenCalledTimes(3)
    expect(graph.mock.calls[0][0].filters.id).toHaveLength(500)
    expect(graph.mock.calls[2][0].filters.id).toHaveLength(1)
    expect("withDeleted" in graph.mock.calls[0][0]).toBe(false)
    graph.mockClear()
    await ports.orderAccess(["c1"])
    expect(graph.mock.calls[0][0]).toMatchObject({
      entity: "order_access",
      fields: ["id", "cart_id"],
    })
  })
  it("asks for no personal field", async () => {
    const graph = jest.fn(async (..._a: any[]) => ({ data: [] }))
    await containerCartCountPorts(container(graph)).currentCarts(["c1"])
    expect(JSON.stringify(graph.mock.calls[0][0].fields)).not.toMatch(
      /email|address|customer/
    )
  })
})

describe("cartCountsWiring", () => {
  it("undefined when the channel has no store", async () => {
    const store = { findStoreByChannel: jest.fn(async () => null) }
    expect(
      await cartCountsWiring(container(jest.fn(), store), "sc_x")
    ).toBeUndefined()
  })
  it("wires the store's id", async () => {
    const store = {
      findStoreByChannel: jest.fn(async () => ({ id: "store_1" })),
    }
    const w = await cartCountsWiring(container(jest.fn(), store), "sc_1")
    expect(w?.store).toBe("store_1")
  })
  it("a lookup failure makes every port fail, never the whole report", async () => {
    const store = {
      findStoreByChannel: jest.fn(async () => {
        throw new Error("db")
      }),
    }
    const w = await cartCountsWiring(container(jest.fn(), store), "sc_1")
    expect(w?.store).toBe("")
    await expect(w!.ports.carts({} as any)).rejects.toThrow("db")
    await expect(w!.ports.getStore("x")).rejects.toThrow("db")
  })
})
