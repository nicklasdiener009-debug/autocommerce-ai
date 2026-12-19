import fc from "fast-check"
import {
  QUALITY_RULES_VERSION,
  RULES,
  scoreProduct,
  type QualityInput,
} from "../rules"
import { refreshQuality } from "../refresh"
import { researchExport, RESEARCH_EXPORT_FORMAT } from "../export"
import { executeRun } from "../../orchestrator/run"
import { harness, rec } from "../../orchestrator/__tests__/fakes"
import type { LinkView, OfferView } from "../../orchestrator/ports"

const NOW = new Date("2026-11-27T12:00:00.000Z")
const recent = new Date(NOW.getTime() - 60000).toISOString()

function input(over: Partial<QualityInput> = {}): QualityInput {
  return {
    variants: [
      { external_variant_id: "V1", sku: "ACME-V1", gtin: "4006381333931" },
    ],
    quarantine: null,
    offers: [
      {
        external_variant_id: "V1",
        stock_state: "in_stock",
        stock_observed_at: recent,
        cost_status: "valid",
        cost_currency: "EUR",
        cost_observed_at: recent,
      },
    ],
    content: {
      de: { title: "Testbecher", description: "x".repeat(250) },
      nl: { title: "Testbeker", description: "Een beschrijving" },
      images: 2,
    },
    attributes: 4,
    supplier_currencies: ["EUR"],
    supplier_success_rate: 1,
    stock_max_age_minutes: 1440,
    cost_max_age_minutes: 10080,
    now: NOW,
    ...over,
  }
}

describe("quality rules", () => {
  it("weights sum to 100 and a complete product scores 100 with every component stored", () => {
    expect(Object.values(RULES).reduce((a, b) => a + b, 0)).toBe(100)
    const s = scoreProduct(input())
    expect(s.score).toBe(100)
    expect(s.rules_version).toBe(QUALITY_RULES_VERSION)
    expect(s.components).toHaveLength(Object.keys(RULES).length)
    expect(s.components.every((c) => c.result === "pass" && c.reason)).toBe(
      true
    )
  })

  it("redistributes no_data weight and shows it", () => {
    const s = scoreProduct(
      input({ supplier_success_rate: null, attributes: null })
    )
    expect(s.score).toBe(100)
    const rel = s.components.find((c) => c.rule === "supplier_reliability")!
    expect(rel).toMatchObject({
      result: "no_data",
      effective_weight: 0,
      points: 0,
    })
    expect(
      s.components.find((c) => c.rule === "cost")!.effective_weight
    ).toBeCloseTo((12 * 100) / 84, 1)
  })

  it("penalises invalid identifiers, stale or unknown stock, missing cost, foreign currency, thin content", () => {
    const stale = new Date(NOW.getTime() - 3 * 86400000).toISOString()
    const s = scoreProduct(
      input({
        variants: [
          {
            external_variant_id: "V1",
            sku: "ACME-V1",
            raw_identifiers: { gtin: "123" },
          },
          { external_variant_id: "V2", sku: null },
        ],
        quarantine: ["duplicate_sku"],
        offers: [
          {
            external_variant_id: "V1",
            stock_state: "unknown",
            stock_observed_at: recent,
            cost_status: "valid",
            cost_currency: "USD",
            cost_observed_at: recent,
          },
          {
            external_variant_id: "V2",
            stock_state: "in_stock",
            stock_observed_at: stale,
            cost_status: "invalid",
            cost_currency: "EUR",
          },
        ],
        content: {
          de: { title: "T", description: "<p>kurz</p>" },
          nl: { title: "T" },
          images: 0,
        },
        attributes: 1,
        supplier_success_rate: 0.85,
      })
    )
    const r = Object.fromEntries(s.components.map((c) => [c.rule, c.result]))
    expect(r).toEqual({
      identifiers: "fail",
      variants: "partial",
      cost: "partial",
      currency: "fail",
      stock: "fail",
      images: "fail",
      description: "fail",
      attributes: "partial",
      content_de: "pass",
      content_nl: "partial",
      supplier_reliability: "partial",
    })
    expect(s.score).toBeLessThan(40)
  })

  it("a product without a catalogue product or offers has no content data and failing cost/stock", () => {
    const s = scoreProduct(
      input({
        content: null,
        offers: [],
        attributes: null,
        supplier_success_rate: null,
      })
    )
    const r = Object.fromEntries(s.components.map((c) => [c.rule, c.result]))
    expect(r).toMatchObject({
      images: "no_data",
      description: "no_data",
      content_de: "no_data",
      content_nl: "no_data",
      cost: "fail",
      stock: "fail",
      currency: "no_data",
    })
    expect(
      scoreProduct(input({ variants: [], offers: [] })).components.find(
        (c) => c.rule === "variants"
      )!.result
    ).toBe("fail")
  })

  it("property: deterministic, integer 0..100, never more than the pass score", () => {
    const arb = fc.record({
      sku: fc.option(fc.stringMatching(/^[A-Z0-9-]{1,10}$/), { nil: null }),
      state: fc.constantFrom(
        "in_stock",
        "out_of_stock",
        "unknown",
        "discontinued"
      ),
      age: fc.integer({ min: 0, max: 20000 }),
      cost: fc.constantFrom("valid", "invalid", "missing", "stale", null),
      cur: fc.constantFrom("EUR", "USD", "eur"),
      desc: fc.string({ maxLength: 400 }),
      images: fc.nat(3),
      attrs: fc.option(fc.nat(6), { nil: null }),
      rate: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), {
        nil: null,
      }),
    })
    fc.assert(
      fc.property(arb, (a) => {
        const at = new Date(NOW.getTime() - a.age * 60000).toISOString()
        const q = input({
          variants: [{ external_variant_id: "V1", sku: a.sku }],
          offers: [
            {
              external_variant_id: "V1",
              stock_state: a.state as any,
              stock_observed_at: at,
              cost_status: a.cost as any,
              cost_currency: a.cur,
              cost_observed_at: at,
            },
          ],
          content: {
            de: { title: "T", description: a.desc },
            nl: {},
            images: a.images,
          },
          attributes: a.attrs,
          supplier_success_rate: a.rate,
        })
        const s1 = scoreProduct(q)
        const s2 = scoreProduct(q)
        return (
          JSON.stringify(s1) === JSON.stringify(s2) &&
          Number.isInteger(s1.score) &&
          s1.score! >= 0 &&
          s1.score! <= 100
        )
      })
    )
  })
})

const link = (id: string, over: Partial<LinkView> = {}): LinkView => ({
  id,
  supplier_id: "acme-test",
  external_product_id: `P-${id}`,
  product_id: `prod_${id}`,
  variants: [{ external_variant_id: `${id}-V`, sku: `${id}-V`.toUpperCase() }],
  brand: "Acme",
  category_ref: "kitchen/mugs",
  attributes: [{ key: "colour", value: "weiß", original: "Weiß" }],
  provenance: {},
  ...over,
})

function wire(
  h: ReturnType<typeof harness>,
  links: LinkView[],
  offers: OfferView[]
) {
  h.ports.links = {
    listLinks: async (_s, p) => links.slice(p.skip, p.skip + p.take),
    getLink: async (id) => links.find((l) => l.id === id) ?? null,
    listMatchCandidates: async () => [],
    decideMatchCandidate: async () => null,
  }
  h.ports.offers = {
    listOffers: async (_s, ids) =>
      offers.filter((o) => !ids || ids.includes(o.external_variant_id)),
    costHistorySummary: async () => ({
      "a-V": {
        changes: 2,
        last_change_at: recent,
        min_amount_minor: "90",
        max_amount_minor: "110",
        currency: "EUR",
      },
    }),
    listPriceAlerts: async () => [],
    acknowledgePriceAlert: async () => null,
    listStockHolds: async () => [],
    acknowledgeStockHold: async () => null,
  }
  h.ports.content = {
    contentOf: async (ids) =>
      new Map(
        ids.map((id) => [
          id,
          {
            product_id: id,
            de: { title: "Titel", description: "Beschreibung" },
            nl: {},
            images: 1,
          },
        ])
      ),
  }
}

describe("quality refresh and research export", () => {
  it("stores one score per link with components; refreshed after a writing run", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "a-V", qty: 3, at: "t1" })]] },
    })
    h.deps.after_run = (run) =>
      refreshQuality(h.deps, run.supplier_id).then(() => undefined)
    wire(
      h,
      [link("a"), link("b", { product_id: null })],
      [
        {
          supplier_id: "acme-test",
          external_variant_id: "a-V",
          stock_state: "in_stock",
          stock_observed_at: new Date(h.clock.t).toISOString(),
          cost: { currency: "EUR", amount_minor: "100" },
          cost_status: "valid",
          cost_observed_at: new Date(h.clock.t).toISOString(),
        },
      ]
    )
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect([...h.store.scores.keys()].sort()).toEqual(["a", "b"])
    const a = h.store.scores.get("a")!
    expect(a).toMatchObject({
      supplier_id: "acme-test",
      product_id: "prod_a",
      rules_version: QUALITY_RULES_VERSION,
    })
    expect(a.score).toBeGreaterThan(h.store.scores.get("b")!.score!)
    expect(await refreshQuality(h.deps, "unknown")).toBe(0)
  })

  it("exports per linked product: identifiers, cost and history, stock, quality, reliability, provenance; no AI call", async () => {
    const h = harness()
    wire(
      h,
      [link("a")],
      [
        {
          supplier_id: "acme-test",
          external_variant_id: "a-V",
          stock_state: "in_stock",
          cost: { currency: "EUR", amount_minor: "100" },
          cost_status: "valid",
        },
      ]
    )
    await refreshQuality(h.deps, "acme-test")
    const out = await researchExport(h.deps, { supplier_id: "acme-test" })
    expect(out.format).toBe(RESEARCH_EXPORT_FORMAT)
    expect(out.suppliers).toEqual(["acme-test"])
    expect(out.reliability["acme-test"].success_rate).toBeNull()
    expect(out.items).toHaveLength(1)
    expect(out.items[0]).toMatchObject({
      link_id: "a",
      brand: "Acme",
      category_ref: "kitchen/mugs",
      variants: [
        {
          sku: "A-V",
          cost: { currency: "EUR", amount_minor: "100" },
          cost_history: { changes: 2 },
          stock_state: "in_stock",
        },
      ],
      quality: { rules_version: QUALITY_RULES_VERSION },
    })
    const all = await researchExport(h.deps, { limit: 0 })
    expect(all.items).toHaveLength(0)
    expect(JSON.stringify(out)).not.toMatch(/SUPPLIER_ACME_TOKEN|email/i)
  })
})
