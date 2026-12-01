import fc from "fast-check"
import type { CanonicalProduct } from "../../contract"
import {
  catalogueProvenance,
  contentHash,
  DEFAULT_OPTION,
  derivedSku,
  linkData,
  MappingError,
  quarantineCode,
  supplierSourceId,
  toFeedProduct,
} from ".."
import { parseFeed } from "../../../../modules/catalogue-import/lib/parse"
import { validateFeed } from "../../../../modules/catalogue-import/lib/validate"
import {
  brandMpnKey,
  proposeMatches,
  type VariantIdentity,
} from "../../../../modules/supplier-catalogue/identity"

const T = "2026-12-01T10:00:00Z"
function canonical(over: Partial<CanonicalProduct> = {}): CanonicalProduct {
  return {
    supplier_id: "acme-test",
    external_product_id: "P-1",
    brand: "Acme",
    content: {
      "de-DE": { title: "Tasse", description: "Gut" },
      "nl-NL": { title: "Mok" },
    },
    attributes: [
      { key: "weight", value: "300", unit: "g", original: "0,3 kg" },
    ],
    images: ["https://img.example.test/a.jpg"],
    variants: [
      {
        external_variant_id: "P-1-S",
        sku: "ACME-1-S",
        gtin: "4006381333931",
        mpn: "MUG-1",
        options: { Größe: "S" },
        title: { "de-DE": "Klein", "nl-NL": "Klein" },
        attributes: [],
        cost: { currency: "EUR", amount_minor: "450" },
        stock_state: "in_stock",
        quantity: 3,
      },
      {
        external_variant_id: "P-1-M",
        options: { Größe: "M" },
        attributes: [],
        stock_state: "unknown",
      },
    ],
    observed_at: T,
    run_id: "ssrun_1",
    provenance: {},
    ...over,
  }
}
const asFeed = (products: unknown[]) =>
  validateFeed(
    parseFeed(
      JSON.stringify({
        format: "autocommerce.catalogue.v1",
        source: { id: supplierSourceId("acme-test") },
        products,
      }),
      "json"
    ),
    { imageHosts: ["img.example.test"], profile: "supplier" }
  )

describe("toFeedProduct", () => {
  it("maps content, options, variants; never a price, stock or status", () => {
    const { product, warnings } = toFeedProduct(canonical())
    expect(product).toEqual({
      external_id: "P-1",
      images: ["https://img.example.test/a.jpg"],
      content: {
        "de-DE": { title: "Tasse", description: "Gut" },
        "nl-NL": { title: "Mok" },
      },
      options: [
        {
          title: { "de-DE": "Größe" },
          values: [{ "de-DE": "S" }, { "de-DE": "M" }],
        },
      ],
      variants: [
        {
          external_id: "P-1-S",
          sku: "ACME-1-S",
          title: { "de-DE": "Klein", "nl-NL": "Klein" },
          options: { Größe: "S" },
          prices: [],
        },
        {
          external_id: "P-1-M",
          sku: "acme-test-P-1-M",
          title: { "de-DE": "M" },
          options: { Größe: "M" },
          prices: [],
        },
      ],
    })
    expect(warnings).toEqual(["variant P-1-M: sku_derived"])
    expect(asFeed([product]).invalid).toEqual([])
  })
  it("uses one technical option when variants name none", () => {
    const p = canonical({
      variants: [
        { external_variant_id: "V:1", attributes: [], stock_state: "unknown" },
      ],
    })
    const { product } = toFeedProduct(p)
    expect(product.options).toEqual([
      {
        title: { ...DEFAULT_OPTION },
        values: [{ "de-DE": "V:1", "nl-NL": "V:1" }],
      },
    ])
    expect(product.variants[0]).toMatchObject({
      sku: "acme-test-V_1",
      title: { "de-DE": "V:1" },
      options: { Variante: "V:1" },
    })
    expect(asFeed([product]).invalid).toEqual([])
  })
  it("maps a category only when it is one of the supplier's catalogue handles", () => {
    expect(
      toFeedProduct(canonical({ category_ref: "kitchen" }), {
        categories: ["kitchen"],
      }).product.category
    ).toBe("kitchen")
    const r = toFeedProduct(canonical({ category_ref: "Küche > Tassen" }), {
      categories: ["kitchen"],
    })
    expect(r.product.category).toBeUndefined()
    expect(r.warnings).toContain("category_unmapped")
  })
  it("refuses what the catalogue cannot hold", () => {
    expect(() => toFeedProduct(canonical({ content: {} }))).toThrow(
      MappingError
    )
    const many = Array.from({ length: 51 }, (_, i) => ({
      external_variant_id: `V${i}`,
      attributes: [],
      stock_state: "unknown" as const,
    }))
    expect(() => toFeedProduct(canonical({ variants: many }))).toThrow(
      /more than 50/
    )
  })
})

describe("supplierSourceId (contract v1.3, M4)", () => {
  it("is always sup-<supplier id>, a valid catalogue source id", () => {
    expect(supplierSourceId("acme-test")).toBe("sup-acme-test")
    expect(supplierSourceId("acme-test")).toMatch(/^[a-z0-9][a-z0-9-]{1,39}$/)
  })
})

describe("derivedSku", () => {
  it("is injective for valid variant IDs and always a catalogue SKU", () => {
    const evid = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/)
    fc.assert(
      fc.property(evid, evid, (a, b) => {
        const sa = derivedSku("acme-test", a)
        expect(sa).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
        if (a !== b) expect(sa).not.toBe(derivedSku("acme-test", b))
      }),
      { numRuns: 1000, seed: 20261201 }
    )
  })
})

describe("contentHash and provenance", () => {
  it("ignores run, time, cost and stock; changes with content", () => {
    const a = contentHash(canonical())
    const later = canonical({
      observed_at: "2026-12-02T00:00:00Z",
      run_id: "ssrun_2",
    })
    later.variants[0].cost = { currency: "EUR", amount_minor: "999" }
    later.variants[0].quantity = 0
    expect(contentHash(later)).toBe(a)
    expect(contentHash(canonical({ brand: "Other" }))).not.toBe(a)
    expect(
      contentHash(canonical({ content: { "de-DE": { title: "Becher" } } }))
    ).not.toBe(a)
  })
  it("keeps connector provenance and records unreported groups honestly", () => {
    const p = canonical({
      provenance: {
        content: {
          supplier_id: "acme-test",
          external_record_id: "P-1",
          source_path: "$.name",
          run_id: "ssrun_1",
          observed_at: T,
          status: "normalised",
        },
      },
    })
    const prov = catalogueProvenance(p)
    expect(prov.content?.source_path).toBe("$.name")
    expect(prov.identity).toMatchObject({
      source_path: "unreported",
      run_id: "ssrun_1",
      status: "valid",
    })
    expect(prov.images).toBeDefined()
    expect(prov.category).toBeUndefined()
    expect(prov).not.toHaveProperty("cost")
    expect(JSON.stringify(prov)).not.toMatch(/AI generated/i)
  })
  it("link data keeps identifiers, attributes and raw identifiers; no cost or stock", () => {
    const d = linkData(canonical())
    expect(d.variants[0]).toMatchObject({ gtin: "4006381333931", mpn: "MUG-1" })
    expect(JSON.stringify(d)).not.toMatch(/amount_minor|quantity|stock_state/)
  })
})

describe("quarantineCode", () => {
  it("maps importer codes to contract codes, defaulting to schema_invalid", () => {
    expect(quarantineCode("missing_field")).toBe("missing_required")
    expect(quarantineCode("invalid_image")).toBe("image_not_allowed")
    expect(quarantineCode("constructor")).toBe("schema_invalid")
  })
})

describe("identity: match candidates (contract 7.1 rule 5)", () => {
  it("folds brand + MPN and refuses too-short keys", () => {
    expect(brandMpnKey("ACME GmbH", "mug-1 0")).toBe("acmegmbh|mug10")
    expect(brandMpnKey("Äcme", "X-100")).toBe(brandMpnKey("acme", "x100"))
    expect(brandMpnKey("A", "X100")).toBeNull()
    expect(brandMpnKey(undefined, "X100")).toBeNull()
  })
  it("proposes pairs only across suppliers, once, in a stable order", () => {
    const v = (
      supplier_id: string,
      link_id: string,
      gtin14: string | null,
      brand_mpn: string | null
    ): VariantIdentity => ({ supplier_id, link_id, gtin14, brand_mpn })
    const mine = [v("a", "l1", "04006381333931", "acme|mug1")]
    const others = [
      v("a", "l2", "04006381333931", null),
      v("b", "l0", "04006381333931", "acme|mug1"),
      v("b", "l0", "04006381333931", null),
    ]
    expect(proposeMatches(mine, others)).toEqual([
      {
        kind: "same_brand_mpn",
        link_a_id: "l0",
        link_b_id: "l1",
        supplier_a_id: "b",
        supplier_b_id: "a",
        match_key: "acme|mug1",
      },
      {
        kind: "same_gtin",
        link_a_id: "l0",
        link_b_id: "l1",
        supplier_a_id: "b",
        supplier_b_id: "a",
        match_key: "04006381333931",
      },
    ])
  })
  it("property: never pairs a supplier with itself, keys always shared, link_a < link_b", () => {
    const id = fc.record({
      supplier_id: fc.constantFrom("a", "b", "c"),
      link_id: fc.constantFrom("l1", "l2", "l3", "l4"),
      gtin14: fc.option(fc.constantFrom("01", "02"), { nil: null }),
      brand_mpn: fc.option(fc.constantFrom("x|1", "y|2"), { nil: null }),
    })
    fc.assert(
      fc.property(
        fc.array(id, { maxLength: 6 }),
        fc.array(id, { maxLength: 6 }),
        (mine, others) => {
          const out = proposeMatches(mine, others)
          expect(new Set(out.map((m) => JSON.stringify(m))).size).toBe(
            out.length
          )
          for (const m of out) {
            expect(m.supplier_a_id).not.toBe(m.supplier_b_id)
            expect(m.link_a_id < m.link_b_id).toBe(true)
            expect(proposeMatches(mine, others)).toEqual(out)
          }
        }
      ),
      { numRuns: 300, seed: 20261201 }
    )
  })
})
