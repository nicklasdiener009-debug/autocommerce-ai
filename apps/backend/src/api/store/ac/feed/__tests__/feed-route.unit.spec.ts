import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { GET } from "../route"
import { STORE_LAUNCH_MODULE } from "../../../../../modules/store-launch/setup"
import { GOVERNANCE_PORT_KEY } from "../../../../../lib/ops/governance-port"
import { FEED_PATH, feedIpKey, feedIpLimit, feedRateLimit } from "../shared"
import middlewares from "../../../../middlewares"

/** GET /store/ac/feed with every service faked; synthetic data only. */

const STORE = {
  id: "acstore_1",
  sales_channel_id: "sc_a",
  price_list_id: "plist_1",
  market: "nl",
  currency: "eur",
  locales: ["nl"],
  storefront_url: "https://shop.example.test",
  publication_enabled: true,
}
let w: {
  store: any
  paused: boolean
  pauseScope?: any
  rows?: any[]
  listStatus?: string
  headers?: Record<string, string>
  graph?: (cfg: any) => any[]
}

const prod = (id: string, channel: string, status = "published") => ({
  id,
  handle: id,
  title: `T ${id}`,
  description: "d",
  thumbnail: "https://img.example.test/x.jpg",
  status,
  metadata: {},
  sales_channels: [{ id: channel }],
  variants: [
    { id: `v_${id}`, sku: `SKU-${id}`, price_set: { id: `ps_${id}` } },
  ],
})

const run = async (channels: string[] | undefined, query: any = {}) => {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (cfg: any) => ({
        data: w.graph
          ? w.graph(cfg)
          : [
              prod("p1", "sc_a"),
              prod("p2", "sc_b"),
              prod("p3", "sc_a", "draft"),
            ],
      }),
    },
    [STORE_LAUNCH_MODULE]: { findStoreByChannel: async () => w.store },
    [Modules.PRICING]: {
      listPriceLists: async () => [{ status: w.listStatus ?? "active" }],
      listPrices: async () =>
        w.rows ?? [
          { price_set_id: "ps_p1", currency_code: "eur", amount: 9.99 },
          { price_set_id: "ps_p2", currency_code: "eur", amount: 5 },
        ],
    },
    [GOVERNANCE_PORT_KEY]: {
      authorize: async () => ({}),
      confirm: async () => undefined,
      isPaused: async (s: any) => ((w.pauseScope = s), w.paused),
    },
  }
  const req: any = {
    query,
    publishable_key_context: channels && { sales_channel_ids: channels },
    scope: { resolve: (k: string) => registry[k] },
  }
  const res: any = {
    code: 0,
    body: undefined as unknown,
    ct: "",
    status(c: number) {
      this.code = c
      return this
    },
    json(b: unknown) {
      this.body = b
    },
    setHeader(k: string, v: string) {
      w.headers = { ...w.headers, [k]: v }
    },
    type(t: string) {
      this.ct = t
      return this
    },
    send(b: unknown) {
      this.body = b
    },
  }
  await GET(req, res)
  return res
}

describe("GET /store/ac/feed", () => {
  const OLD = process.env.STOREFRONT_INDEXING
  beforeEach(() => {
    w = { store: { ...STORE }, paused: false }
    process.env.STOREFRONT_INDEXING = "1"
  })
  afterAll(() => {
    if (OLD === undefined) delete process.env.STOREFRONT_INDEXING
    else process.env.STOREFRONT_INDEXING = OLD
  })

  it("serves only the key store's published, priced products as XML", async () => {
    const res = await run(["sc_a"])
    expect(res.code).toBe(200)
    expect(res.ct).toBe("application/xml")
    expect(res.body).toContain("<g:id>SKU-p1</g:id>")
    expect(res.body).toContain("9.99 EUR")
    expect(res.body).not.toContain("SKU-p2")
    expect(res.body).not.toContain("SKU-p3")
    expect(w.pauseScope).toEqual({
      action: "publication.publish",
      store_id: "acstore_1",
    })
  })
  it("sets short public cache headers", async () => {
    await run(["sc_a"])
    expect(w.headers).toMatchObject({
      "Cache-Control": "public, max-age=900",
      Vary: "x-publishable-api-key",
    })
  })
  it("uses only the base price row, not tier or rule rows", async () => {
    w.rows = [
      { price_set_id: "ps_p1", currency_code: "eur", amount: 9.99 },
      {
        price_set_id: "ps_p1",
        currency_code: "eur",
        amount: 1,
        min_quantity: 5,
      },
      {
        price_set_id: "ps_p1",
        currency_code: "eur",
        amount: 2,
        rules_count: 1,
      },
      {
        price_set_id: "ps_p1",
        currency_code: "eur",
        amount: 3,
        price_rules: [{ attribute: "region_id" }],
      },
    ]
    const res = await run(["sc_a"])
    expect(res.body).toContain("9.99 EUR")
    expect(res.body).not.toMatch(/(^|>)(1|2|3)\.00 EUR/)
  })
  it("skips rows with a max quantity and reads the price set from the nested relation", async () => {
    w.rows = [
      {
        price_set_id: "ps_p1",
        currency_code: "eur",
        amount: 4,
        max_quantity: 10,
      },
      { price_set_id: "ps_p1", currency_code: "usd", amount: 6 },
      {
        price_set: { id: "ps_p1" },
        currency_code: "eur",
        amount: 8.5,
        min_quantity: 0,
      },
    ]
    const res = await run(["sc_a"])
    expect(res.body).toContain("8.50 EUR")
    expect(res.body).not.toContain("4.00 EUR")
    expect(res.body).not.toContain("6.00")
  })
  it("tolerates products without channels, variants or a price set", async () => {
    w.graph = () => [
      { ...prod("p1", "sc_a"), sales_channels: undefined },
      { ...prod("p4", "sc_a"), variants: undefined },
      {
        ...prod("p5", "sc_a"),
        variants: [{ id: "v_p5", sku: "SKU-p5" }],
      },
      prod("p1", "sc_a"),
    ]
    const res = await run(["sc_a"])
    expect(res.code).toBe(200)
    expect(res.body).toContain("9.99 EUR")
    expect(res.body).not.toContain("SKU-p5")
  })
  it("reads the next page while a full page came back, and stops at a short one", async () => {
    const pages: number[] = []
    w.rows = [{ price_set_id: "ps_last", currency_code: "eur", amount: 7 }]
    w.graph = (cfg: any) => {
      pages.push(cfg.pagination.skip)
      return cfg.pagination.skip === 0
        ? Array.from({ length: 500 }, (_, i) => prod(`q${i}`, "sc_a"))
        : [prod("last", "sc_a")]
    }
    const res = await run(["sc_a"])
    expect(pages).toEqual([0, 500])
    expect(res.code).toBe(200)
    expect(res.body).toContain("SKU-last")
  })
  it("lists nothing when the store price list is not active", async () => {
    w.listStatus = "draft"
    const res = await run(["sc_a"])
    expect(res.code).toBe(200)
    expect(res.body).not.toContain("<item>")
  })
  it("serves TSV on request", async () => {
    const res = await run(["sc_a"], { format: "tsv" })
    expect(res.ct).toBe("text/tab-separated-values")
    expect(res.body.split("\n")[1]).toContain("SKU-p1\t")
  })
  it("refuses a key without exactly one store", async () => {
    expect((await run(undefined)).code).toBe(400)
    expect((await run(["a", "b"])).code).toBe(400)
  })
  it("404 for an unknown store", async () => {
    w.store = null
    expect((await run(["sc_a"])).code).toBe(404)
  })
  it("403 when indexing is off or publication is disabled", async () => {
    delete process.env.STOREFRONT_INDEXING
    expect((await run(["sc_a"])).code).toBe(403)
    process.env.STOREFRONT_INDEXING = "1"
    w.store = { ...STORE, publication_enabled: false }
    expect((await run(["sc_a"])).code).toBe(403)
  })
  it("423 when paused", async () => {
    w.paused = true
    const res = await run(["sc_a"])
    expect(res.code).toBe(423)
    expect(res.body).toMatchObject({ code: "feed_paused" })
  })
  it("429 with Retry-After once the store's feed builds are used up (IR-W2-97 F-1)", async () => {
    const before = process.env.FEED_STORE_RATE_LIMIT
    process.env.FEED_STORE_RATE_LIMIT = "2"
    w.store = { ...STORE, id: "acstore_feed_limit" }
    try {
      expect((await run(["sc_a"])).code).toBe(200)
      expect((await run(["sc_a"])).code).toBe(200)
      const res = await run(["sc_a"])
      expect(res.code).toBe(429)
      expect(res.body).toEqual({
        code: "rate_limited",
        message: "Too many requests",
      })
      expect(Number(w.headers?.["Retry-After"])).toBeGreaterThan(0)
    } finally {
      if (before === undefined) delete process.env.FEED_STORE_RATE_LIMIT
      else process.env.FEED_STORE_RATE_LIMIT = before
    }
  })
  it("does not count closed or paused stores against the store budget", async () => {
    const before = process.env.FEED_STORE_RATE_LIMIT
    process.env.FEED_STORE_RATE_LIMIT = "1"
    w.store = { ...STORE, id: "acstore_feed_closed" }
    try {
      w.paused = true
      expect((await run(["sc_a"])).code).toBe(423)
      expect((await run(["sc_a"])).code).toBe(423)
      w.paused = false
      expect((await run(["sc_a"])).code).toBe(200)
    } finally {
      if (before === undefined) delete process.env.FEED_STORE_RATE_LIMIT
      else process.env.FEED_STORE_RATE_LIMIT = before
    }
  })
})

describe("feed IP rate limit middleware (IR-W2-97 F-1)", () => {
  it("is registered for GET on the feed path with a default of 20", () => {
    const mw = middlewares as any
    const entry = mw.routes.find((r: any) => r.matcher === FEED_PATH)
    expect(entry.methods ?? entry.method).toEqual(["GET"])
    expect(entry.middlewares).toContain(feedRateLimit)
    const before = process.env.FEED_RATE_LIMIT
    delete process.env.FEED_RATE_LIMIT
    expect(feedIpLimit()).toBe(20)
    if (before !== undefined) process.env.FEED_RATE_LIMIT = before
  })
  it("answers 429 past the per-IP limit and passes before it", async () => {
    const before = process.env.FEED_RATE_LIMIT
    process.env.FEED_RATE_LIMIT = "1"
    const req: any = {
      headers: {},
      socket: { remoteAddress: "203.0.113.97" },
      scope: { resolve: () => undefined },
    }
    expect(feedIpKey(req)).toBe("203.0.113.97")
    const res: any = {
      code: 0,
      headers: {} as Record<string, string>,
      setHeader(k: string, v: string) {
        this.headers[k] = v
      },
      status(c: number) {
        this.code = c
        return this
      },
      json() {},
    }
    const next = jest.fn()
    try {
      await feedRateLimit(req, res, next)
      expect(next).toHaveBeenCalledTimes(1)
      await feedRateLimit(req, res, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(res.code).toBe(429)
      expect(res.headers["Retry-After"]).toBeDefined()
    } finally {
      if (before === undefined) delete process.env.FEED_RATE_LIMIT
      else process.env.FEED_RATE_LIMIT = before
    }
  })
})
