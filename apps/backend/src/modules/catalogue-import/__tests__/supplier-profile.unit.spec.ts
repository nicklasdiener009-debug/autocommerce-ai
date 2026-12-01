import { parseFeed } from "../lib/parse"
import {
  planProduct,
  translationKey,
  type CatalogueState,
  type ExistingProduct,
} from "../lib/plan"
import { validateFeed } from "../lib/validate"

/**
 * Supplier profile of the catalogue import (catalogue-import.md section 10,
 * v1.4): prices, stock, images, descriptions and Dutch labels optional; absent
 * ones are not managed; no status; `publish_requires_price`. The operator
 * feed profile is unchanged (its tests are in import.unit.spec.ts).
 */

const SOURCE = "acme-test"
const flags = { confirm_updates: false, publish: false }

function supplierProduct(over: Record<string, unknown> = {}) {
  return {
    external_id: "P-1",
    images: [],
    content: { "de-DE": { title: "Tasse" } },
    options: [
      { title: { "de-DE": "Variante" }, values: [{ "de-DE": "P-1-S" }] },
    ],
    variants: [
      {
        external_id: "P-1-S",
        sku: "acme-test-P-1-S",
        title: { "de-DE": "P-1-S" },
        options: { Variante: "P-1-S" },
        prices: [],
      },
    ],
    ...over,
  }
}
const feed = (products: unknown[]) => ({
  format: "autocommerce.catalogue.v1",
  source: { id: SOURCE },
  products,
})
const validate = (f: unknown, profile: "feed" | "supplier") =>
  validateFeed(parseFeed(JSON.stringify(f), "json"), {
    imageHosts: ["img.example.test"],
    profile,
  })

function emptyState(): CatalogueState {
  return {
    owned: new Map(),
    handles: new Map(),
    skus: new Map(),
    titles: new Map(),
    categories: new Set(),
    translations: new Map(),
  }
}

/** State after the supplier product was created (operator may have added price, image, category). */
function createdState(
  extra: Partial<ExistingProduct> = {},
  eurPrice = false
): CatalogueState {
  const st = emptyState()
  const existing: ExistingProduct = {
    id: "prod_1",
    external_id: `${SOURCE}:P-1`,
    handle: "imp-acme-test-p-1",
    title: "Tasse",
    subtitle: null,
    description: null,
    status: "draft",
    thumbnail: null,
    images: [],
    category_handles: [],
    options: [
      {
        id: "opt_1",
        title: "Variante",
        values: [{ id: "optval_1", value: "P-1-S" }],
      },
    ],
    variants: [
      {
        id: "var_1",
        sku: "acme-test-P-1-S",
        title: "P-1-S",
        external_id: "P-1-S",
        metadata: {},
        options: { Variante: "P-1-S" },
        prices: eurPrice
          ? [
              {
                id: "price_1",
                currency_code: "eur",
                amount: 19.95,
                has_rules: false,
              },
            ]
          : [],
        inventory_item_id: "iitem_1",
        stocked_quantity: 0,
      },
    ],
    metadata: { ac_import: { source: SOURCE, external_id: "P-1" } },
    ...extra,
  }
  st.owned.set("P-1", existing)
  st.handles.set(existing.handle, {
    id: "prod_1",
    external_id: existing.external_id,
  })
  st.skus.set("acme-test-P-1-S", { variant_id: "var_1", product_id: "prod_1" })
  const tr = (ref: string, id: string, t: Record<string, string>) =>
    st.translations.set(translationKey(ref, id, "de-DE"), {
      id: `tr_${ref}`,
      translations: t,
    })
  tr("product", "prod_1", { title: "Tasse", subtitle: "", description: "" })
  tr("product_option", "opt_1", { title: "Variante" })
  tr("product_option_value", "optval_1", { value: "P-1-S" })
  tr("product_variant", "var_1", { title: "P-1-S" })
  return st
}

describe("validate: supplier profile", () => {
  it("accepts a product without prices, stock, images, description or Dutch labels", () => {
    const v = validate(feed([supplierProduct()]), "supplier")
    expect(v.invalid).toEqual([])
    expect(v.valid).toHaveLength(1)
  })
  it("the same product is still invalid in the operator feed profile", () => {
    const v = validate(feed([supplierProduct()]), "feed")
    expect(v.valid).toEqual([])
    const codes = v.invalid[0].errors.map((e) => e.path)
    expect(codes).toEqual(
      expect.arrayContaining([
        "images",
        "variants.0.prices",
        "variants.0.stock",
      ])
    )
  })
  it("refuses a status: supplier catalogue runs never publish", () => {
    const v = validate(
      feed([supplierProduct({ status: "published" })]),
      "supplier"
    )
    expect(v.invalid[0].errors[0]).toMatchObject({
      path: "status",
      code: "unknown_field",
    })
    expect(
      validate(feed([supplierProduct({ status: "draft" })]), "supplier").valid
    ).toEqual([])
  })
  it("still validates a price if one is given (one EUR price at most)", () => {
    const bad = supplierProduct()
    ;(bad.variants[0] as any).prices = [{ currency: "usd", amount: "1.00" }]
    expect(validate(feed([bad]), "supplier").invalid[0].errors[0].code).toBe(
      "invalid_currency"
    )
  })
})

describe("plan: supplier profile", () => {
  const vp = () => validate(feed([supplierProduct()]), "supplier").valid[0]

  it("creates as draft with no selling price", () => {
    const rec = planProduct(SOURCE, vp(), emptyState(), flags, {
      supplier: true,
    })
    expect(rec).toMatchObject({
      action: "create",
      result: "would_apply",
      target_status: "draft",
    })
  })

  it("a repeated identical product is unchanged (no perpetual Dutch, stock or price changes)", () => {
    const rec = planProduct(SOURCE, vp(), createdState(), flags, {
      supplier: true,
    })
    expect(rec.changes).toEqual([])
    expect(rec).toMatchObject({ action: "unchanged", result: "no_change" })
  })

  it("an operator-set price, image and category are not managed when the supplier sends none", () => {
    const st = createdState(
      {
        images: ["https://img.example.test/a.jpg"],
        thumbnail: "https://img.example.test/a.jpg",
        category_handles: ["kitchen"],
      },
      true
    )
    const rec = planProduct(SOURCE, vp(), st, flags, { supplier: true })
    expect(rec.changes).toEqual([])
  })

  it("without the supplier option the same state proposes removing images and category", () => {
    const st = createdState({
      images: ["https://img.example.test/a.jpg"],
      thumbnail: "https://img.example.test/a.jpg",
      category_handles: ["kitchen"],
    })
    const rec = planProduct(SOURCE, vp(), st, flags)
    expect(rec.changes.map((c) => c.field).sort()).toEqual([
      "category",
      "images",
    ])
  })

  it("a content change needs confirmation as before", () => {
    const p = validate(
      feed([
        supplierProduct({ content: { "de-DE": { title: "Neue Tasse" } } }),
      ]),
      "supplier"
    ).valid[0]
    const rec = planProduct(SOURCE, p, createdState(), flags, {
      supplier: true,
    })
    expect(rec).toMatchObject({
      action: "update",
      result: "needs_confirmation",
    })
    const ok = planProduct(
      SOURCE,
      p,
      createdState(),
      { ...flags, confirm_updates: true },
      { supplier: true }
    )
    expect(ok.result).toBe("would_apply")
  })

  it("a SKU change on the same external variant needs confirmation", () => {
    const f = supplierProduct()
    ;(f.variants[0] as any).sku = "NEW-SKU"
    const rec = planProduct(
      SOURCE,
      validate(feed([f]), "supplier").valid[0],
      createdState(),
      flags,
      { supplier: true }
    )
    expect(rec.changes).toContainEqual(
      expect.objectContaining({ field: "variant.sku", new: "NEW-SKU" })
    )
    expect(rec.result).toBe("needs_confirmation")
  })
})

describe("plan: publish_requires_price", () => {
  // The planner rule protects every profile; supplier runs never ask to publish.
  const publishing = (st: CatalogueState) => {
    const vp = validate(feed([supplierProduct()]), "supplier").valid[0]
    vp.product.status = "published"
    return planProduct(
      SOURCE,
      vp,
      st,
      { confirm_updates: true, publish: true },
      { supplier: true }
    )
  }
  it("a new product without an EUR price is created as draft with a warning", () => {
    const rec = publishing(emptyState())
    expect(rec.target_status).toBe("draft")
    expect(rec.warnings.map((w) => w.code)).toContain("publish_requires_price")
  })
  it("an existing draft without an EUR price stays draft", () => {
    const rec = publishing(createdState())
    expect(rec.target_status).toBe("draft")
    expect(rec.changes.find((c) => c.field === "status")).toBeUndefined()
    expect(rec.warnings.map((w) => w.code)).toContain("publish_requires_price")
  })
  it("an existing draft with an operator EUR price may be published", () => {
    const rec = publishing(createdState({}, true))
    expect(rec.target_status).toBe("published")
    expect(rec.warnings.map((w) => w.code)).not.toContain(
      "publish_requires_price"
    )
  })
})
