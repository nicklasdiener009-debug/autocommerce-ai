import { StoreLaunchError } from "../../../../../modules/store-launch/errors"
import { GET as listStores, POST as createStore } from "../route"
import { GET as getStore } from "../[id]/route"
import { GET as setupCheck } from "../[id]/setup-check/route"
import { POST as switchRoute } from "../[id]/switch/route"
import { POST as pricesRoute } from "../[id]/prices/route"

const setup = {
  createStore: jest.fn(),
  inspectStore: jest.fn(),
  setPublicationEnabled: jest.fn(),
  setMeasurementCartCountsEnabled: jest.fn(),
  setStorePrices: jest.fn(),
}
const stores = { listStores: jest.fn(), getStore: jest.fn() }
const liveStoreIds = jest.fn()
const lockOrder: string[] = []
const renew = jest.fn()
jest.mock("../../../../../modules/store-launch/setup", () => ({
  storeSetup: () => setup,
}))
jest.mock("../../../../../lib/launch/publish/medusa", () => ({
  containerLaunchDeps: () => ({ stores, lock: {} }),
}))
const isPaused = jest.fn()
jest.mock("../../../../../lib/ops/pause-guard", () => ({
  ...jest.requireActual("../../../../../lib/ops/pause-guard"),
  pauseCheck:
    () =>
    (...a: unknown[]) =>
      isPaused(...a),
}))
const logger = { info: jest.fn() }
jest.mock("../../../../../lib/launch/publish/state", () => ({
  liveStoreIds: (...a: unknown[]) => liveStoreIds(...a),
}))
jest.mock("../../../../../lib/launch/publish/publish", () => ({
  withProductLock: async (_l: unknown, id: string, fn: any) => {
    lockOrder.push(id)
    return fn({ renew })
  },
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const query = { graph: jest.fn() }
const users = { listUsers: jest.fn() }
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "store_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === "user"
          ? users
          : k === "query"
            ? query
            : k === "logger"
              ? logger
              : undefined,
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }

beforeEach(() => {
  jest.resetAllMocks()
  lockOrder.length = 0
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  isPaused.mockResolvedValue(false)
})

describe("POST /admin/ac/stores", () => {
  const ok = {
    name: "NL shop",
    market: "nl",
    locales: ["nl"],
    storefront_url: "https://shop.example",
  }
  it("API keys and deleted users get 403 before the body is read; the creation is logged with the user", async () => {
    for (const auth_context of [apiKey, undefined]) {
      const r = res()
      await createStore(req({ body: ok, auth_context }), r)
      expect(r.statusCode).toBe(403)
    }
    users.listUsers.mockResolvedValue([])
    let r = res()
    await createStore(req({ body: {} }), r)
    expect(r.statusCode).toBe(403)
    expect(setup.createStore).not.toHaveBeenCalled()
    users.listUsers.mockResolvedValue([{ id: "user_1" }])
    setup.createStore.mockResolvedValue({
      store: { id: "store_9" },
      created: true,
    })
    r = res()
    await createStore(req({ body: ok }), r)
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("store=store_9 created=true actor=user_1")
    )
  })

  it("rejects bad bodies before touching the setup service", async () => {
    for (const body of [
      {},
      { ...ok, market: "fr" },
      { ...ok, locales: [] },
      { ...ok, locales: ["a", "b", "c", "d", "e"] },
      { ...ok, name: "" },
      { ...ok, storefront_url: "" },
      { ...ok, extra: 1 },
    ]) {
      const r = res()
      await createStore(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(setup.createStore).not.toHaveBeenCalled()
  })

  it("201 when created, 200 when completing an existing store", async () => {
    setup.createStore.mockResolvedValueOnce({
      store: { id: "s" },
      created: true,
    })
    let r = res()
    await createStore(req({ body: ok }), r)
    expect(r.statusCode).toBe(201)
    setup.createStore.mockResolvedValueOnce({
      store: { id: "s" },
      created: false,
    })
    r = res()
    await createStore(req({ body: ok }), r)
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ store: { id: "s" }, created: false })
  })

  it("maps a StoreLaunchError", async () => {
    setup.createStore.mockRejectedValue(
      new StoreLaunchError("bad_url", 400, "bad url")
    )
    const r = res()
    await createStore(req({ body: ok }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body).toEqual({ code: "bad_url", message: "bad url" })
  })
})

describe("GET stores", () => {
  it("lists, and refuses any query parameter", async () => {
    stores.listStores.mockResolvedValue([{ id: "s" }])
    let r = res()
    await listStores(req(), r)
    expect(r.body).toEqual({ stores: [{ id: "s" }] })
    r = res()
    await listStores(req({ query: { x: "1" } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("get by id: 404 for a malformed id, otherwise the store", async () => {
    let r = res()
    await getStore(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    expect(stores.getStore).not.toHaveBeenCalled()
    stores.getStore.mockResolvedValue({ id: "store_1" })
    r = res()
    await getStore(req(), r)
    expect(r.body).toEqual({ store: { id: "store_1" } })
  })

  it("setup-check reports ok only without problems", async () => {
    let r = res()
    await setupCheck(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    setup.inspectStore.mockResolvedValueOnce([])
    r = res()
    await setupCheck(req(), r)
    expect(r.body).toEqual({ store_id: "store_1", ok: true, problems: [] })
    setup.inspectStore.mockResolvedValueOnce(["no_key"])
    r = res()
    await setupCheck(req(), r)
    expect(r.body).toEqual({
      store_id: "store_1",
      ok: false,
      problems: ["no_key"],
    })
  })
})

describe("POST stores/:id/switch", () => {
  it("API keys get 403 and no switch changes", async () => {
    const r = res()
    await switchRoute(
      req({ auth_context: apiKey, body: { publication_enabled: true } }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(setup.setPublicationEnabled).not.toHaveBeenCalled()
  })

  it("needs at least one known boolean switch", async () => {
    for (const body of [{}, { publication_enabled: "yes" }, { other: true }]) {
      const r = res()
      await switchRoute(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
  })

  it("passes the verified identity, not the raw auth context", async () => {
    setup.setPublicationEnabled.mockResolvedValue({ id: "store_1" })
    const r = res()
    await switchRoute(req({ body: { publication_enabled: false } }), r)
    expect(setup.setPublicationEnabled).toHaveBeenCalledWith("store_1", false, {
      actor_type: "user",
      actor_id: "user_1",
    })
    expect(r.body).toEqual({ store: { id: "store_1" } })
  })

  it("applies both switches and returns the last result", async () => {
    setup.setPublicationEnabled.mockResolvedValue({ v: 1 })
    setup.setMeasurementCartCountsEnabled.mockResolvedValue({ v: 2 })
    const r = res()
    await switchRoute(
      req({
        body: {
          publication_enabled: true,
          measurement_cart_counts_enabled: true,
        },
      }),
      r
    )
    expect(r.body).toEqual({ store: { v: 2 } })
  })

  it("404 for a bad id comes before the identity check", async () => {
    const r = res()
    await switchRoute(req({ params: { id: "a b" }, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(404)
  })

  it("maps a refused switch", async () => {
    setup.setPublicationEnabled.mockRejectedValue(
      new StoreLaunchError("not_ready", 409, "setup incomplete")
    )
    const r = res()
    await switchRoute(req({ body: { publication_enabled: true } }), r)
    expect(r.statusCode).toBe(409)
  })
})

describe("POST stores/:id/prices", () => {
  const prices = [
    { variant_id: "var_b", amount: "1999", currency: "eur" },
    { variant_id: "var_a", amount: 500, currency: "eur" },
    { variant_id: "var_c", amount: 700, currency: "eur" },
  ]
  const wire = (
    productsByVariant: Record<string, string>,
    channels: string[][]
  ) => {
    stores.getStore.mockResolvedValue({
      id: "store_1",
      sales_channel_id: "sc_1",
    })
    query.graph.mockImplementation(async ({ entity, filters }: any) => {
      if (entity === "variant")
        return {
          data: (filters.id as string[]).map((id) => ({
            id,
            product_id: productsByVariant[id],
          })),
        }
      return {
        data: (filters.id as string[]).map((id, i) => ({
          id,
          sales_channels: (channels[i] ?? []).map((c) => ({ id: c })),
        })),
      }
    })
    liveStoreIds.mockResolvedValue([])
  }

  it("403 for API keys; nothing is read or written", async () => {
    const r = res()
    await pricesRoute(req({ auth_context: apiKey, body: { prices } }), r)
    expect(r.statusCode).toBe(403)
    expect(query.graph).not.toHaveBeenCalled()
    expect(setup.setStorePrices).not.toHaveBeenCalled()
  })

  it("rejects region rows, non-eur, zero, leading-zero and over-long amounts, empty lists", async () => {
    const row = prices[0]
    for (const bad of [
      [],
      [{ ...row, region_id: "reg_1" }],
      [{ ...row, currency: "usd" }],
      [{ ...row, amount: 0 }],
      [{ ...row, amount: "0" }],
      [{ ...row, amount: "012" }],
      [{ ...row, amount: "1".repeat(16) }],
      [{ ...row, amount: 1.5 }],
      [{ ...row, amount: -1 }],
      [{ ...row, variant_id: "a b" }],
    ]) {
      const r = res()
      await pricesRoute(req({ body: { prices: bad } }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(setup.setStorePrices).not.toHaveBeenCalled()
  })

  it("a governance pause on price.apply answers 409 paused, writes nothing and is checked under the locks", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [[]])
    isPaused.mockResolvedValue(true)
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("paused")
    expect(r.body.action).toBe("price.apply")
    expect(isPaused).toHaveBeenCalledWith({
      action: "price.apply",
      store_id: "store_1",
    })
    expect(lockOrder).toEqual(["prod_a"])
    expect(setup.setStorePrices).not.toHaveBeenCalled()
  })

  it("an unapproved price change is refused before the pause is even asked", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [["sc_1"]])
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.body.code).toBe("price_approval_required")
    expect(isPaused).not.toHaveBeenCalled()
  })

  it("404 on a bad store id before auth or body checks", async () => {
    const r = res()
    await pricesRoute(req({ params: { id: "a b" }, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(404)
  })

  it("locks every product once, in sorted id order, and renews around the check", async () => {
    wire({ var_a: "prod_z", var_b: "prod_a", var_c: "prod_z" }, [[], []])
    setup.setStorePrices.mockResolvedValue({ written: 3 })
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(lockOrder).toEqual(["prod_a", "prod_z"])
    expect(renew).toHaveBeenCalledTimes(4) // 2 leases, before and after the check
    expect(setup.setStorePrices).toHaveBeenCalledWith("store_1", prices)
    expect(r.body).toEqual({ written: 3 })
  })

  it("409 price_approval_required when the product is linked to the store's channel", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [
      ["sc_other", "sc_1"],
    ])
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("price_approval_required")
    expect(setup.setStorePrices).not.toHaveBeenCalled()
  })

  it("409 when a publication record says live here even if unlinked", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [["sc_other"]])
    liveStoreIds.mockResolvedValue(["store_1"])
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(409)
    expect(setup.setStorePrices).not.toHaveBeenCalled()
  })

  it("writes when the product is live only in another store", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [["sc_other"]])
    liveStoreIds.mockResolvedValue(["store_2"])
    setup.setStorePrices.mockResolvedValue({ ok: 1 })
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(200)
  })

  it("unknown variants go to the service (it answers 404), not blocked", async () => {
    wire({}, [])
    query.graph.mockImplementation(async () => ({ data: [] }))
    setup.setStorePrices.mockRejectedValue(
      new StoreLaunchError("variant_not_found", 404, "variant not found")
    )
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(404)
    expect(lockOrder).toEqual([])
  })

  it("a held lock answers 423 through the shared error mapping", async () => {
    wire({ var_a: "prod_a", var_b: "prod_a", var_c: "prod_a" }, [[]])
    const { LaunchError } = jest.requireActual(
      "../../../../../lib/launch/publish/errors"
    )
    setup.setStorePrices.mockRejectedValue(
      new LaunchError("publication_busy", 423, "busy")
    )
    const r = res()
    await pricesRoute(req({ body: { prices } }), r)
    expect(r.statusCode).toBe(423)
  })
})
