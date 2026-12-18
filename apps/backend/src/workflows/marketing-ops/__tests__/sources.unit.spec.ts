import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  MARKETING_ADAPTERS_KEY,
  MARKETING_CLOCK_KEY,
  MARKETING_MAILER_KEY,
  MARKETING_ORDER_FACTS_KEY,
  MARKETING_PRODUCT_FACTS_KEY,
  MARKETING_VALIDATION_FACTS_KEY,
  MockMailOutbox,
  defaultAdapterId,
  resolveAdapters,
  resolveClock,
  resolveMailer,
  resolveOrderFacts,
  resolveProductFacts,
  resolveValidationFacts,
} from "../sources"
import { PRODUCT_VALIDATION_MODULE } from "../../../modules/product-validation"

/** AG-015-11: unit tests for the marketing-ops fact, adapter, mail and clock sources. */

const containerOf = (m: Record<string, unknown>) => ({
  resolve: (k: string) => {
    if (!(k in m)) throw new Error(`not registered: ${k}`)
    return m[k]
  },
})

describe("resolveClock", () => {
  it("uses a bound clock", () => {
    const now = new Date("2026-01-01T00:00:00Z")
    const c = containerOf({ [MARKETING_CLOCK_KEY]: { now: () => now } })
    expect(resolveClock(c).now()).toBe(now)
  })
  it("falls back to the system clock when nothing or a bad value is bound", () => {
    expect(resolveClock(containerOf({})).now()).toBeInstanceOf(Date)
    expect(
      resolveClock(containerOf({ [MARKETING_CLOCK_KEY]: {} })).now()
    ).toBeInstanceOf(Date)
    expect(
      resolveClock(containerOf({ [MARKETING_CLOCK_KEY]: null })).now()
    ).toBeInstanceOf(Date)
  })
})

describe("resolveAdapters", () => {
  it("serves the in-process mock adapters, one per channel, with key lookup", () => {
    const reg = resolveAdapters(containerOf({}))
    const a = reg.get(defaultAdapterId("email"))
    expect(a?.kind).toBe("mock")
    expect(reg.keyLookupGuaranteed(defaultAdapterId("email"))).toBe(true)
    expect(reg.get("nope")).toBeNull()
    expect(reg.keyLookupGuaranteed("nope")).toBe(false)
    // The same registry is reused for the whole process.
    expect(
      resolveAdapters(containerOf({})).get(defaultAdapterId("email"))
    ).toBe(a)
  })
  it("prefers a bound registry", () => {
    const bound = { get: () => null, keyLookupGuaranteed: () => false }
    expect(
      resolveAdapters(containerOf({ [MARKETING_ADAPTERS_KEY]: bound }))
    ).toBe(bound)
  })
})

describe("resolveMailer", () => {
  it("returns one shared mock outbox by default and records mails", async () => {
    const m = resolveMailer(containerOf({}))
    expect(m).toBe(resolveMailer(containerOf({})))
    await m.send({
      store_id: "sc_a",
      subject_key: "k",
      template: "campaign",
      kind: "mock",
    })
    expect(
      (m as MockMailOutbox).sent[(m as MockMailOutbox).sent.length - 1]
        ?.subject_key
    ).toBe("k")
  })
  it("accepts a bound mock mailer and refuses a non-mock one", () => {
    const mock = { kind: "mock", send: async () => {} }
    expect(resolveMailer(containerOf({ [MARKETING_MAILER_KEY]: mock }))).toBe(
      mock
    )
    const live = { kind: "live", send: async () => {} }
    const got = resolveMailer(containerOf({ [MARKETING_MAILER_KEY]: live }))
    expect(got).not.toBe(live)
    expect(got.kind).toBe("mock")
  })
  it("keeps the outbox bounded to 10000 mails", async () => {
    const box = new MockMailOutbox()
    for (let i = 0; i < 10_005; i++)
      await box.send({
        store_id: "s",
        subject_key: String(i),
        template: "campaign",
        kind: "mock",
      })
    expect(box.sent).toHaveLength(10_000)
    expect(box.sent[0].subject_key).toBe("5")
  })
})

describe("resolveValidationFacts", () => {
  it("uses a bound source", async () => {
    const src = { read: async () => null }
    expect(
      resolveValidationFacts(
        containerOf({ [MARKETING_VALIDATION_FACTS_KEY]: src })
      )
    ).toBe(src)
  })
  const svcWith = (
    latest: unknown,
    full: unknown
  ): ReturnType<typeof containerOf> =>
    containerOf({
      [PRODUCT_VALIDATION_MODULE]: {
        latestFinishedRun: async () => latest,
        getRun: async () => full,
      },
    })
  it("returns null when no run finished", async () => {
    expect(
      await resolveValidationFacts(svcWith(null, null)).read("l", "s")
    ).toBeNull()
  })
  it("maps the margin pairs of the latest run", async () => {
    const c = svcWith(
      {
        id: "run_1",
        link_id: "l",
        product_id: "p",
        store_id: "sc_a",
        effective_status: "validated",
        finished_at: "2026-12-01T10:00:00Z",
      },
      {
        results: [
          { check_id: "other" },
          {
            check_id: "commercial.margin",
            details: {
              pairs: [
                {
                  variant_id: "v1",
                  market: "nl",
                  status: "ok",
                  calculation: {
                    net_price: 100,
                    contribution: 40,
                    margin_bp: 4000,
                  },
                },
                { variant_id: "v2", market: "de", status: "missing" },
              ],
            },
          },
        ],
      }
    )
    const f = await resolveValidationFacts(c).read("l", "sc_a")
    expect(f).toMatchObject({
      run_id: "run_1",
      store_id: "sc_a",
      finished_at: "2026-12-01T10:00:00.000Z",
    })
    expect(f!.margin_pairs).toEqual([
      {
        variant_id: "v1",
        market: "nl",
        status: "ok",
        calculation: {
          net_price: "100",
          contribution: "40",
          margin_bp: "4000",
        },
      },
      { variant_id: "v2", market: "de", status: "missing", calculation: null },
    ])
  })
  it("tolerates a run without results, store or finish time", async () => {
    const f = await resolveValidationFacts(
      svcWith(
        { id: "r", link_id: "l", product_id: "p", effective_status: "x" },
        {}
      )
    ).read("l", "s")
    expect(f).toMatchObject({
      store_id: null,
      finished_at: null,
      margin_pairs: [],
    })
  })
})

describe("resolveProductFacts", () => {
  const prod = (p: unknown) =>
    containerOf({
      [Modules.PRODUCT]: { listProducts: async () => (p ? [p] : []) },
    })
  it("uses a bound source", () => {
    const src = { read: async () => null }
    expect(
      resolveProductFacts(containerOf({ [MARKETING_PRODUCT_FACTS_KEY]: src }))
    ).toBe(src)
  })
  it("returns null for an unknown product", async () => {
    expect(await resolveProductFacts(prod(null)).read("p")).toBeNull()
  })
  it("keeps only the facts Medusa holds", async () => {
    expect(
      await resolveProductFacts(
        prod({
          title: "Mug",
          material: "ceramic",
          origin_country: "NL",
          weight: "350",
        })
      ).read("p")
    ).toEqual({
      title: "Mug",
      material: "ceramic",
      origin_country: "nl",
      weight_g: 350,
    })
  })
  it("drops empty, missing and non-integer facts", async () => {
    expect(
      await resolveProductFacts(
        prod({ title: 5, material: "", origin_country: "", weight: 1.5 })
      ).read("p")
    ).toEqual({})
    expect(
      await resolveProductFacts(prod({ title: "x", weight: null })).read("p")
    ).toEqual({ title: "x" })
  })
})

describe("resolveOrderFacts", () => {
  const STRIPE = "pp_stripe-checkout_stripe-checkout"
  const order = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    currency_code: "EUR",
    sales_channel_id: "sc_a",
    total: 121,
    item_total: 121,
    item_tax_total: 21,
    payment_collections: [
      {
        payments: [
          {
            provider_id: STRIPE,
            captured_at: "2026-12-01T00:00:00Z",
            canceled_at: null,
            captures: [{ amount: 121 }],
            refunds: [],
          },
        ],
      },
    ],
    ...over,
  })
  const withQuery = (data: unknown[][]) => {
    const calls: any[] = []
    const q = {
      graph: async (a: unknown) => {
        calls.push(a)
        return { data: data[calls.length - 1] ?? [] }
      },
    }
    return { c: containerOf({ [ContainerRegistrationKeys.QUERY]: q }), calls }
  }
  it("uses a bound source", () => {
    const src = { read: async () => new Map() }
    expect(
      resolveOrderFacts(containerOf({ [MARKETING_ORDER_FACTS_KEY]: src }))
    ).toBe(src)
  })
  it("does not query for an empty id list", async () => {
    const { c, calls } = withQuery([])
    expect((await resolveOrderFacts(c).read([])).size).toBe(0)
    expect(calls).toHaveLength(0)
  })
  it("reads orders de-duplicated, unknown ids map to null", async () => {
    const { c, calls } = withQuery([[order("o1")]])
    const out = await resolveOrderFacts(c).read(["o1", "o1", "o2"])
    expect(calls[0].filters.id).toEqual(["o1", "o2"])
    expect(out.get("o2")).toBeNull()
    expect(out.get("o1")).toEqual({
      order_id: "o1",
      store_id: "sc_a",
      paid_verified: true,
      net_sales_minor: 100_00,
      currency: "eur",
    })
  })
  it("marks unpaid orders unverified, floors net sales at 0 and tolerates bad totals", async () => {
    const { c } = withQuery([
      [
        order("unpaid", { payment_collections: [], sales_channel_id: null }),
        order("neg", { item_total: 5, item_tax_total: 9 }),
        order("bad", { item_total: "abc", currency_code: undefined }),
      ],
    ])
    const out = await resolveOrderFacts(c).read(["unpaid", "neg", "bad"])
    expect(out.get("unpaid")).toMatchObject({
      paid_verified: false,
      store_id: null,
    })
    expect(out.get("neg")!.net_sales_minor).toBe(0)
    expect(out.get("bad")).toMatchObject({ net_sales_minor: 0, currency: "" })
  })
  it("reads in chunks of 200", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `o${i}`)
    const { c, calls } = withQuery([[], [], []])
    await resolveOrderFacts(c).read(ids)
    expect(calls.map((x) => x.filters.id.length)).toEqual([200, 200, 50])
  })
  it("treats null amounts as zero and numeric wrappers as numbers", async () => {
    const { c } = withQuery([
      [order("n", { item_total: { numeric: 50 }, item_tax_total: null })],
    ])
    expect(
      (await resolveOrderFacts(c).read(["n"])).get("n")!.net_sales_minor
    ).toBe(50_00)
  })
})
