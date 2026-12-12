import { containerCatalogue, containerLaunchDeps } from "../medusa"
import type { StoreProfile } from "../../types"
import { store as storeFixture } from "../../__fixtures__/inputs"

/**
 * The real wiring, against a fake container: which Medusa workflow or
 * service each catalogue port call reaches, and with what input.
 */

const mockRuns: { name: string; input: any }[] = []
const mockSetStorePrices = jest.fn()

jest.mock("@medusajs/medusa/core-flows", () => {
  const wf = (name: string) => () => ({
    run: async ({ input }: { input: unknown }) => {
      mockRuns.push({ name, input })
    },
  })
  return {
    batchPriceListPricesWorkflow: wf("batch"),
    linkProductsToSalesChannelWorkflow: wf("link"),
    updateProductsWorkflow: wf("update"),
  }
})
jest.mock("../../../../modules/store-launch/setup", () => ({
  STORE_LAUNCH_MODULE: "store_launch",
  storeSetup: () => ({
    setStorePrices: mockSetStorePrices,
    inspectStore: async (id: string) => [`checked_${id}`],
  }),
}))
jest.mock("../../../validation/run/medusa", () => ({
  containerValidationDeps: () => ({ marker: "validation" }),
}))
jest.mock("../../../supplier/orchestrator/lock", () => ({
  ...jest.requireActual("../../../supplier/orchestrator/lock"),
  medusaLock: () => ({ marker: "lock" }),
}))

const store: StoreProfile = storeFixture()

function container(opts: {
  products?: any[]
  variants?: any[]
  prices?: any[]
}) {
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({
    data: entity === "product" ? (opts.products ?? []) : (opts.variants ?? []),
  }))
  const listPrices = jest.fn(async () => opts.prices ?? [])
  const logger = { info: jest.fn(), warn: jest.fn() }
  const registry: Record<string, unknown> = {
    query: { graph },
    logger,
    pricing: { listPrices },
    store_launch: { marker: "stores" },
    lifecycle: { marker: "lifecycle" },
  }
  return {
    c: { resolve: (k: string) => registry[k] } as any,
    graph,
    listPrices,
    logger,
  }
}

beforeEach(() => {
  mockRuns.length = 0
  mockSetStorePrices.mockReset()
})

describe("containerCatalogue", () => {
  it("reads a product's status and its channel ids, or null", async () => {
    const { c, graph } = container({
      products: [
        {
          id: "prod_1",
          status: "published",
          sales_channels: [{ id: "sc_a" }, null, { id: "sc_b" }],
        },
      ],
    })
    await expect(containerCatalogue(c).product("prod_1")).resolves.toEqual({
      status: "published",
      channel_ids: ["sc_a", "sc_b"],
    })
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "product",
        filters: { id: "prod_1" },
      })
    )
    const none = container({ products: [{ id: "p", status: "draft" }] })
    await expect(containerCatalogue(none.c).product("p")).resolves.toEqual({
      status: "draft",
      channel_ids: [],
    })
    await expect(
      containerCatalogue(container({}).c).product("x")
    ).resolves.toBeNull()
  })

  it("writes store prices through the store setup, only when there are any", async () => {
    const cat = containerCatalogue(container({}).c)
    await cat.setStorePrices(store, [])
    expect(mockSetStorePrices).not.toHaveBeenCalled()
    await cat.setStorePrices(store, [
      {
        variant_id: "v1",
        market: "nl",
        amount: "4840",
        currency: "eur",
        tax_inclusive: true,
      },
    ])
    expect(mockSetStorePrices).toHaveBeenCalledWith(store.id, [
      { variant_id: "v1", amount: "4840", currency: "eur" },
    ])
  })

  it("deletes only the rows of the named variants from the store's list", async () => {
    const { c, listPrices } = container({
      variants: [
        { id: "v1", price_set: { id: "ps_1" } },
        { id: "v2", price_set: null },
        null,
      ],
      prices: [
        { id: "price_1", price_set_id: "ps_1" },
        { id: "price_2", price_set: { id: "ps_1" } },
        { id: "price_3", price_set_id: "ps_other" },
      ],
    })
    const cat = containerCatalogue(c)
    await cat.removeStorePrices(store, [])
    expect(mockRuns).toHaveLength(0)
    await cat.removeStorePrices(store, ["v1", "v2"])
    expect(listPrices).toHaveBeenCalledWith(
      { price_list_id: [store.price_list_id] },
      expect.anything()
    )
    expect(mockRuns).toEqual([
      {
        name: "batch",
        input: {
          data: {
            id: store.price_list_id,
            create: [],
            update: [],
            delete: ["price_1", "price_2"],
          },
        },
      },
    ])
  })

  it("does nothing when no row of the list belongs to those variants", async () => {
    const { c } = container({
      variants: [{ id: "v1", price_set: { id: "ps_1" } }],
      prices: [{ id: "price_3", price_set_id: "ps_other" }],
    })
    await containerCatalogue(c).removeStorePrices(store, ["v1"])
    expect(mockRuns).toHaveLength(0)
  })

  it("links, unlinks and sets the status with the core workflows only", async () => {
    const cat = containerCatalogue(container({}).c)
    await cat.link("prod_1", "sc_a")
    await cat.unlink("prod_1", "sc_a")
    await cat.setStatus("prod_1", "published")
    expect(mockRuns).toEqual([
      { name: "link", input: { id: "sc_a", add: ["prod_1"] } },
      { name: "link", input: { id: "sc_a", remove: ["prod_1"] } },
      {
        name: "update",
        input: { selector: { id: "prod_1" }, update: { status: "published" } },
      },
    ])
  })
})

describe("containerLaunchDeps", () => {
  it("wires the modules, the store check, a clock and a prefixed logger", async () => {
    const { c, logger } = container({})
    const deps = containerLaunchDeps(c)
    expect(deps.stores).toEqual({ marker: "stores" })
    expect(deps.lifecycle).toEqual({ marker: "lifecycle" })
    expect(deps.validation).toEqual({ marker: "validation" })
    expect(deps.lock).toEqual({ marker: "lock" })
    await expect(deps.inspectStore("acstore_a")).resolves.toEqual([
      "checked_acstore_a",
    ])
    expect(Math.abs(deps.now().getTime() - Date.now())).toBeLessThan(1000)
    deps.logger.info("publication.applied", { event_id: "e1" })
    deps.logger.warn("publication.failed")
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("publication.applied")
    )
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("publication.failed")
    )
  })
})
