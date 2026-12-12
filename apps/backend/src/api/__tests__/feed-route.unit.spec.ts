import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { GET } from "../store/ac/feed/route"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"

/**
 * B114-04: GET /store/ac/feed with Query, pricing, store-launch and
 * governance replaced by fakes: store scope, gates, per-store isolation,
 * price-row selection and formats.
 */

const mockPaused = { value: false, calls: [] as unknown[] }
jest.mock("../../lib/ops/governance-port", () => ({
  resolveGovernance: () => ({
    isPaused: async (a: unknown) => {
      mockPaused.calls.push(a)
      return mockPaused.value
    },
  }),
}))

const STORE_A = {
  id: "acstore_a",
  sales_channel_id: "sc_a",
  market: "nl",
  currency: "eur",
  locales: ["nl"],
  storefront_url: "https://a.example.test",
  publication_enabled: true,
  price_list_id: "plist_a",
}
const STORE_B = {
  ...STORE_A,
  id: "acstore_b",
  sales_channel_id: "sc_b",
  market: "de",
  locales: ["de"],
  storefront_url: "https://b.example.test",
  price_list_id: "plist_b",
}

const prod = (id: string, channels: string[], ps: string) => ({
  id,
  handle: id,
  title: `T ${id}`,
  description: "d",
  thumbnail: "https://img.example.test/x.jpg",
  status: "published",
  metadata: {},
  sales_channels: channels.map((c) => ({ id: c })),
  variants: [{ id: `v_${id}`, sku: `S-${id}`, price_set: { id: ps } }],
})

type World = {
  stores: Record<string, any>
  products: any[]
  listStatus: Record<string, string>
  prices: Record<string, any[]>
  graphCalls: any[]
}
let world: World

const query = {
  graph: jest.fn(async (cfg: any) => {
    world.graphCalls.push(cfg)
    const ids: string[] = cfg.filters.sales_channels.id
    const data = world.products
      .filter((p) => p.sales_channels.some((c: any) => ids.includes(c.id)))
      .slice(cfg.pagination.skip, cfg.pagination.skip + cfg.pagination.take)
    return { data }
  }),
}
const pricing = {
  listPriceLists: jest.fn(async (f: any) =>
    f.id.map((id: string) => ({ id, status: world.listStatus[id] ?? "active" }))
  ),
  listPrices: jest.fn(async (f: any) =>
    f.price_list_id.flatMap((id: string) => world.prices[id] ?? [])
  ),
}
const launch = {
  findStoreByChannel: jest.fn(
    async (ch: string) =>
      Object.values(world.stores).find((s) => s.sales_channel_id === ch) ?? null
  ),
}
const quietLogger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() }
const scope = {
  resolve: (k: string) => {
    if (k === ContainerRegistrationKeys.QUERY) return query
    if (k === Modules.PRICING) return pricing
    if (k === STORE_LAUNCH_MODULE) return launch
    // IR-W2-97 F-1 per-store limiter logs through the container logger.
    if (k === ContainerRegistrationKeys.LOGGER) return quietLogger
    throw new Error(`unexpected ${k}`)
  },
}

function call(channels: unknown, q: Record<string, unknown> = {}) {
  const res: any = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    contentType: "",
    status(c: number) {
      this.statusCode = c
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
    type(t: string) {
      this.contentType = t
      return this
    },
    send(b: unknown) {
      this.body = b
      return this
    },
    setHeader(k: string, v: string) {
      this.headers[k] = v
    },
  }
  const req: any = {
    scope,
    query: q,
    publishable_key_context:
      channels === undefined ? undefined : { sales_channel_ids: channels },
  }
  return GET(req, res).then(() => res)
}

const base = (psId: string, amount: number, over: any = {}) => ({
  price_set_id: psId,
  currency_code: "eur",
  amount,
  min_quantity: null,
  max_quantity: null,
  price_rules: [],
  rules_count: 0,
  ...over,
})

const OLD_ENV = process.env.STOREFRONT_INDEXING
beforeEach(() => {
  process.env.STOREFRONT_INDEXING = "1"
  mockPaused.value = false
  mockPaused.calls = []
  jest.clearAllMocks()
  world = {
    stores: { a: { ...STORE_A }, b: { ...STORE_B } },
    products: [
      prod("pa", ["sc_a"], "ps_a"),
      prod("pb", ["sc_b"], "ps_b"),
      prod("pab", ["sc_a", "sc_b"], "ps_ab"),
    ],
    listStatus: {},
    prices: {
      plist_a: [base("ps_a", 10), base("ps_ab", 20)],
      plist_b: [base("ps_b", 30), base("ps_ab", 40)],
    },
    graphCalls: [],
  }
})
afterAll(() => {
  process.env.STOREFRONT_INDEXING = OLD_ENV
})

const ids = (xml: string) =>
  [...xml.matchAll(/<g:id>([^<]*)<\/g:id>/g)].map((m) => m[1])
const prices = (xml: string) =>
  [...xml.matchAll(/<g:price>([^<]*)<\/g:price><g:availability>/g)].map(
    (m) => m[1]
  )

describe("feed route gates", () => {
  it.each([
    ["no key context", undefined],
    ["no channels", []],
    ["two channels", ["sc_a", "sc_b"]],
    ["non-string channel", [7]],
  ])("400 store_scope_required for %s", async (_n, ch) => {
    const res = await call(ch)
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatchObject({ code: "store_scope_required" })
    expect(query.graph).not.toHaveBeenCalled()
  })

  it("404 for a channel without a store", async () => {
    const res = await call(["sc_unknown"])
    expect(res.statusCode).toBe(404)
    expect(res.body).toMatchObject({ code: "store_not_found" })
  })

  it.each([
    [
      "publication disabled",
      () => (world.stores.a.publication_enabled = false),
    ],
    ["indexing env unset", () => delete process.env.STOREFRONT_INDEXING],
    ["indexing env not 1", () => (process.env.STOREFRONT_INDEXING = "true")],
  ])("403 feed_disabled when %s", async (_n, setup) => {
    setup()
    const res = await call(["sc_a"])
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "feed_disabled" })
    expect(query.graph).not.toHaveBeenCalled()
  })

  it("423 feed_paused when publication is paused for this store", async () => {
    mockPaused.value = true
    const res = await call(["sc_a"])
    expect(res.statusCode).toBe(423)
    expect(res.body).toMatchObject({ code: "feed_paused" })
    expect(mockPaused.calls).toEqual([
      { action: "publication.publish", store_id: "acstore_a" },
    ])
    expect(query.graph).not.toHaveBeenCalled()
  })
})

describe("feed route per-store isolation", () => {
  it("serves each store only its own products at its own price list", async () => {
    const a = await call(["sc_a"])
    const b = await call(["sc_b"])
    expect(a.statusCode).toBe(200)
    expect(ids(a.body)).toEqual(["S-pa", "S-pab"])
    expect(prices(a.body)).toEqual(["10.00 EUR", "20.00 EUR"])
    expect(ids(b.body)).toEqual(["S-pb", "S-pab"])
    expect(prices(b.body)).toEqual(["30.00 EUR", "40.00 EUR"])
    expect(a.body).not.toContain("b.example.test")
    expect(b.body).not.toContain("a.example.test")
    expect(pricing.listPrices.mock.calls.map((c) => c[0])).toEqual([
      { price_list_id: ["plist_a"] },
      { price_list_id: ["plist_b"] },
    ])
    // Query filtered on the key's channel only.
    expect(world.graphCalls.map((c) => c.filters)).toEqual([
      { status: "published", sales_channels: { id: ["sc_a"] } },
      { status: "published", sales_channels: { id: ["sc_b"] } },
    ])
  })

  it("drops a row Query returns for another channel", async () => {
    query.graph.mockImplementationOnce(async () => ({
      data: [prod("leak", ["sc_b"], "ps_b"), prod("pa", ["sc_a"], "ps_a")],
    }))
    const res = await call(["sc_a"])
    expect(ids(res.body)).toEqual(["S-pa"])
  })

  it("pages through Query until a short page", async () => {
    world.products = Array.from({ length: 1001 }, (_, i) =>
      prod(`p${String(i).padStart(4, "0")}`, ["sc_a"], `ps_${i}`)
    )
    world.prices.plist_a = world.products.map((p, i) => base(`ps_${i}`, 1))
    const res = await call(["sc_a"])
    expect(world.graphCalls.map((c) => c.pagination.skip)).toEqual([
      0, 500, 1000,
    ])
    expect(ids(res.body)).toHaveLength(1001)
  })
})

describe("feed route price rows", () => {
  it("lists nothing when the store's price list is not active", async () => {
    world.listStatus.plist_a = "draft"
    const res = await call(["sc_a"])
    expect(res.statusCode).toBe(200)
    expect(ids(res.body)).toEqual([])
    expect(pricing.listPrices).not.toHaveBeenCalled()
  })

  it.each([
    ["a quantity tier", { min_quantity: 2 }],
    ["a max quantity", { max_quantity: 10 }],
    ["a price rule", { price_rules: [{ attribute: "region_id" }] }],
    ["a rules count", { rules_count: 1 }],
    ["another currency", { currency_code: "usd" }],
  ])("ignores a row with %s", async (_n, over) => {
    world.prices.plist_a = [base("ps_a", 99, over), base("ps_ab", 20)]
    const res = await call(["sc_a"])
    expect(ids(res.body)).toEqual(["S-pab"])
  })

  it("keeps a base row with min_quantity 0", async () => {
    world.prices.plist_a = [base("ps_a", 5, { min_quantity: 0 })]
    const res = await call(["sc_a"])
    expect(ids(res.body)).toEqual(["S-pa"])
    expect(prices(res.body)).toEqual(["5.00 EUR"])
  })
})

describe("feed route formats", () => {
  it("serves XML by default with cache and Vary headers", async () => {
    const res = await call(["sc_a"])
    expect(res.contentType).toBe("application/xml")
    expect(res.headers).toEqual({
      "Cache-Control": "public, max-age=900",
      Vary: "x-publishable-api-key",
    })
    expect(String(res.body).startsWith("<?xml")).toBe(true)
  })

  it("serves TSV on format=tsv, same items", async () => {
    const res = await call(["sc_a"], { format: "tsv" })
    expect(res.contentType).toBe("text/tab-separated-values")
    const rows = String(res.body).trim().split("\n")
    expect(rows.slice(1).map((r) => r.split("\t")[0])).toEqual([
      "S-pa",
      "S-pab",
    ])
  })

  it("is idempotent: the same request twice gives the same body", async () => {
    const a = await call(["sc_a"])
    const b = await call(["sc_a"])
    expect(b.body).toBe(a.body)
  })
})
