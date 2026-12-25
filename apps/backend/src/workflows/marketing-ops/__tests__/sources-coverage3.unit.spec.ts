import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"
import {
  defaultAdapterId,
  MARKETING_ADAPTERS_KEY,
  MARKETING_CLOCK_KEY,
  MARKETING_MAILER_KEY,
  MARKETING_ORDER_FACTS_KEY,
  MARKETING_PRODUCT_FACTS_KEY,
  MARKETING_VALIDATION_FACTS_KEY,
  MockMailOutbox,
  resolveAdapters,
  resolveClock,
  resolveMailer,
  resolveOrderFacts,
  resolveProductFacts,
  resolveValidationFacts,
} from "../sources"

const container = (map: Record<string, unknown>) => ({
  resolve: (key: string) => {
    if (!(key in map)) throw new Error(`not registered: ${key}`)
    return map[key]
  },
})

describe("marketing-ops sources: bound ports", () => {
  it("uses a bound clock, and falls back to the system clock when none (or a malformed one) is bound", () => {
    const fixed = new Date("2026-01-02T03:04:05Z")
    expect(
      resolveClock(container({ [MARKETING_CLOCK_KEY]: { now: () => fixed } }))
        .now()
        .toISOString()
    ).toBe(fixed.toISOString())
    const before = Date.now()
    expect(resolveClock(container({})).now().getTime()).toBeGreaterThanOrEqual(
      before
    )
    // A binding without a callable `now` is ignored, not trusted.
    const bad = resolveClock(container({ [MARKETING_CLOCK_KEY]: { now: 1 } }))
    expect(bad.now()).toBeInstanceOf(Date)
  })

  it("uses a bound validation / product / order source before the default", async () => {
    const v = { read: jest.fn().mockResolvedValue("v") }
    const p = { read: jest.fn().mockResolvedValue("p") }
    const o = { read: jest.fn().mockResolvedValue("o") }
    const c = container({
      [MARKETING_VALIDATION_FACTS_KEY]: v,
      [MARKETING_PRODUCT_FACTS_KEY]: p,
      [MARKETING_ORDER_FACTS_KEY]: o,
    })
    expect(await resolveValidationFacts(c).read("l", "s")).toBe("v")
    expect(await resolveProductFacts(c).read("x")).toBe("p")
    expect(await resolveOrderFacts(c).read(["a"])).toBe("o")
    expect(v.read).toHaveBeenCalledWith("l", "s")
  })
})

describe("marketing-ops sources: adapters", () => {
  it("serves one mock adapter per channel, lookup guaranteed, none for an unknown id", () => {
    const reg = resolveAdapters(container({}))
    const id = defaultAdapterId("meta_ads")
    expect(id).toBe("mock_meta_ads")
    const a = reg.get(id)
    expect(a?.kind).toBe("mock")
    expect(reg.keyLookupGuaranteed(id)).toBe(true)
    expect(reg.get("live_meta_ads")).toBeNull()
    // Fail closed: an unknown adapter never guarantees key lookup.
    expect(reg.keyLookupGuaranteed("live_meta_ads")).toBe(false)
    // The process registry is shared between resolutions.
    expect(resolveAdapters(container({})).get(id)).toBe(a)
  })

  it("prefers a bound registry", () => {
    const bound = { get: jest.fn(), keyLookupGuaranteed: jest.fn() }
    expect(
      resolveAdapters(container({ [MARKETING_ADAPTERS_KEY]: bound }))
    ).toBe(bound)
  })
})

describe("marketing-ops sources: mailer", () => {
  it("refuses a non-mock mailer: marketing mail stays simulated", () => {
    const live = { kind: "live", send: jest.fn() }
    const m = resolveMailer(container({ [MARKETING_MAILER_KEY]: live }))
    expect(m).not.toBe(live)
    expect(m.kind).toBe("mock")
  })

  it("accepts a bound mock mailer", () => {
    const mock = { kind: "mock", send: jest.fn() }
    expect(resolveMailer(container({ [MARKETING_MAILER_KEY]: mock }))).toBe(
      mock
    )
  })

  it("the outbox records mail as mock and keeps at most 10 000 messages", async () => {
    const box = new MockMailOutbox()
    const mail = {
      store_id: "s",
      subject_key: "k",
      template: "campaign" as const,
      kind: "mock" as const,
    }
    for (let i = 0; i < 10_003; i++) {
      await box.send({ ...mail, subject_key: `k${i}` })
    }
    expect(box.sent).toHaveLength(10_000)
    expect(box.sent[0].subject_key).toBe("k3")
    expect(box.sent.every((m) => m.kind === "mock")).toBe(true)
  })
})

describe("marketing-ops sources: default validation facts", () => {
  const run = {
    id: "run_1",
    link_id: "l1",
    product_id: "p1",
    store_id: "s1",
    effective_status: "passed",
    finished_at: "2026-02-03T04:05:06Z",
  }

  it("returns null when no finished run exists", async () => {
    const svc = {
      latestFinishedRun: jest.fn().mockResolvedValue(null),
      getRun: jest.fn(),
    }
    const c = container({ product_validation: svc })
    // module key is resolved from the constant; build the container lazily
    const { PRODUCT_VALIDATION_MODULE } = jest.requireActual(
      "../../../modules/product-validation"
    )
    const facts = await resolveValidationFacts(
      container({ [PRODUCT_VALIDATION_MODULE]: svc })
    ).read("l1", "s1")
    expect(facts).toBeNull()
    expect(svc.getRun).not.toHaveBeenCalled()
    void c
  })

  it("maps margin pairs, stringifies values and tolerates malformed detail", async () => {
    const { PRODUCT_VALIDATION_MODULE } = jest.requireActual(
      "../../../modules/product-validation"
    )
    const svc = {
      latestFinishedRun: jest.fn().mockResolvedValue(run),
      getRun: jest.fn().mockResolvedValue({
        results: [
          { check_id: "other", details: { pairs: [{ variant_id: "x" }] } },
          {
            check_id: "commercial.margin",
            details: {
              pairs: [
                {
                  variant_id: 7,
                  market: "nl",
                  status: "passed",
                  calculation: {
                    net_price: 1000,
                    contribution: 250,
                    margin_bp: 2500,
                  },
                },
                { variant_id: "v2", market: "de", status: "failed" },
              ],
            },
          },
        ],
      }),
    }
    const facts = await resolveValidationFacts(
      container({ [PRODUCT_VALIDATION_MODULE]: svc })
    ).read("l1", "s1")
    expect(facts).toEqual({
      run_id: "run_1",
      link_id: "l1",
      product_id: "p1",
      store_id: "s1",
      effective_status: "passed",
      finished_at: "2026-02-03T04:05:06.000Z",
      margin_pairs: [
        {
          variant_id: "7",
          market: "nl",
          status: "passed",
          calculation: {
            net_price: "1000",
            contribution: "250",
            margin_bp: "2500",
          },
        },
        { variant_id: "v2", market: "de", status: "failed", calculation: null },
      ],
    })

    // No margin result at all, no store, no finish time.
    svc.latestFinishedRun.mockResolvedValue({
      ...run,
      store_id: undefined,
      finished_at: null,
    })
    svc.getRun.mockResolvedValue({})
    const bare = await resolveValidationFacts(
      container({ [PRODUCT_VALIDATION_MODULE]: svc })
    ).read("l1", "s1")
    expect(bare).toMatchObject({
      store_id: null,
      finished_at: null,
      margin_pairs: [],
    })
    // `pairs` that is not an array is treated as empty.
    svc.getRun.mockResolvedValue({
      results: [{ check_id: "commercial.margin", details: { pairs: "x" } }],
    })
    expect(
      (
        await resolveValidationFacts(
          container({ [PRODUCT_VALIDATION_MODULE]: svc })
        ).read("l1", "s1")
      )?.margin_pairs
    ).toEqual([])
  })
})

describe("marketing-ops sources: default product facts", () => {
  const read = (p: unknown) => {
    const svc = {
      listProducts: jest.fn().mockResolvedValue(p === null ? [] : [p]),
    }
    return {
      svc,
      out: resolveProductFacts(container({ product: svc })).read("prod_1"),
    }
  }

  it("returns null for an unknown product", async () => {
    const { svc, out } = read(null)
    expect(await out).toBeNull()
    expect(svc.listProducts).toHaveBeenCalledWith(
      { id: "prod_1" },
      expect.objectContaining({ take: 1 })
    )
  })

  it("states only the facts Medusa holds, lower-casing the origin", async () => {
    const { out } = read({
      title: "Mug",
      material: "ceramic",
      origin_country: "NL",
      weight: "350",
    })
    expect(await out).toEqual({
      title: "Mug",
      material: "ceramic",
      origin_country: "nl",
      weight_g: 350,
    })
  })

  it("omits empty or unusable facts instead of guessing", async () => {
    for (const weight of [null, undefined, "1.5", "abc"]) {
      const { out } = read({
        title: 12,
        material: "",
        origin_country: "",
        weight,
      })
      expect(await out).toEqual({})
    }
    // A zero weight is a real value.
    const { out } = read({ title: "x", weight: 0 })
    expect(await out).toEqual({ title: "x", weight_g: 0 })
  })
})

describe("marketing-ops sources: default order facts", () => {
  const paid = (over: Record<string, unknown> = {}) => ({
    id: "o1",
    currency_code: "EUR",
    sales_channel_id: "sc1",
    total: 121,
    item_total: 121,
    item_tax_total: 21,
    payment_collections: [
      {
        payments: [
          {
            provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
            captured_at: "2026-01-01",
            captures: [{ amount: 121 }],
            refunds: [],
          },
        ],
      },
    ],
    ...over,
  })

  const source = (data: unknown[][]) => {
    const graph = jest.fn()
    for (const d of data) graph.mockResolvedValueOnce({ data: d })
    return {
      graph,
      src: resolveOrderFacts(container({ query: { graph } })),
    }
  }

  it("returns an empty map without querying when given no ids", async () => {
    const { graph, src } = source([])
    expect((await src.read([])).size).toBe(0)
    expect(graph).not.toHaveBeenCalled()
  })

  it("deduplicates ids, marks missing orders null and computes net sales", async () => {
    const { graph, src } = source([[paid()]])
    const out = await src.read(["o1", "o1", "missing"])
    expect(graph).toHaveBeenCalledTimes(1)
    expect(graph.mock.calls[0][0].filters.id).toEqual(["o1", "missing"])
    expect(out.get("missing")).toBeNull()
    expect(out.get("o1")).toEqual({
      order_id: "o1",
      store_id: "sc1",
      paid_verified: true,
      net_sales_minor: 10000,
      currency: "eur",
    })
  })

  it("flags any refund, even a partial one, so attribution never credits the order (70)", async () => {
    const partRefund = paid({
      id: "o2",
      payment_collections: [
        {
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "x",
              captures: [{ amount: 200 }],
              refunds: [{ amount: 10 }],
            },
          ],
        },
      ],
    })
    const { src } = source([[paid(), partRefund]])
    const out = await src.read(["o1", "o2"])
    expect(out.get("o1")?.refunded).toBeUndefined()
    // Paid-verified (captured covers the total) but refunded: still not credited.
    expect(out.get("o2")).toMatchObject({ paid_verified: true, refunded: true })
  })

  it("is not paid-verified when capture is partial, refunded, cancelled or by another provider", async () => {
    const mk = (over: Record<string, unknown>) =>
      paid({ id: `o${Math.random()}`, ...over })
    const partial = mk({
      payment_collections: [
        {
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "x",
              captures: [{ amount: 100 }],
            },
          ],
        },
      ],
    })
    const refunded = mk({
      payment_collections: [
        {
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "x",
              captures: [{ amount: 121 }],
              refunds: [{ amount: 1 }],
            },
          ],
        },
      ],
    })
    const cancelled = mk({ canceled_at: "2026-01-02" })
    const other = mk({
      payment_collections: [
        {
          payments: [
            {
              provider_id: "pp_other",
              captured_at: "x",
              captures: [{ amount: 121 }],
            },
          ],
        },
      ],
    })
    const orders = [partial, refunded, cancelled, other]
    const { src } = source([orders])
    const out = await src.read(orders.map((o) => o.id as string))
    for (const o of orders) {
      expect(out.get(o.id as string)?.paid_verified).toBe(false)
    }
  })

  it("clamps negative net sales to zero and survives unreadable amounts", async () => {
    const neg = paid({ id: "neg", item_total: 10, item_tax_total: 50 })
    const bad = paid({ id: "bad", item_total: "oops", currency_code: null })
    const noTax = paid({
      id: "nt",
      item_total: { numeric: 50 },
      item_tax_total: null,
      sales_channel_id: undefined,
    })
    const { src } = source([[neg, bad, noTax]])
    const out = await src.read(["neg", "bad", "nt"])
    expect(out.get("neg")?.net_sales_minor).toBe(0)
    expect(out.get("bad")).toMatchObject({ net_sales_minor: 0, currency: "" })
    expect(out.get("nt")).toMatchObject({
      net_sales_minor: 5000,
      store_id: null,
    })
  })

  it("queries in chunks of 200 ids", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `o${i}`)
    const { graph, src } = source([[], [], []])
    const out = await src.read(ids)
    expect(graph).toHaveBeenCalledTimes(3)
    expect(graph.mock.calls.map((c) => c[0].filters.id.length)).toEqual([
      200, 200, 50,
    ])
    expect(out.size).toBe(450)
    expect([...out.values()].every((v) => v === null)).toBe(true)
  })
})
