import fc from "fast-check"
import type { CanonicalProduct } from "../../contract"
import {
  imageProblem,
  validateCostObservation,
  validateProduct,
  validateProductBatch,
  validateStockObservation,
  type CanonicalRules,
} from ".."

/** Synthetic supplier data only (PROMPT-004 11.2 cases). */
const rules: CanonicalRules = {
  supplier_id: "acme-test",
  currencies: ["USD"],
  image_hosts: ["img.example.test"],
  attribute_keys: { bezug: "material" },
}
const T = "2026-11-29T10:00:00Z"

function product(
  over: Partial<CanonicalProduct> = {},
  variant: Record<string, unknown> = {}
): any {
  return {
    supplier_id: "acme-test",
    external_product_id: "P-1",
    brand: "Acme",
    content: {
      "de-DE": { title: "Tasse", description: "<p>Eine <b>gute</b> Tasse</p>" },
      "nl-NL": { title: "Mok" },
    },
    attributes: [
      { key: "Gewicht", value: "0.3", unit: "kg", original: "0,3 kg" },
    ],
    images: ["https://img.example.test/a.jpg"],
    variants: [
      {
        external_variant_id: "P-1-S",
        sku: "ACME-P1-S",
        gtin: "4006381333931",
        mpn: "MUG-1",
        options: { Größe: "S" },
        attributes: [],
        cost: { currency: "EUR", amount_minor: "450" },
        stock_state: "in_stock",
        quantity: 7,
        ...variant,
      },
    ],
    observed_at: T,
    run_id: "ssrun_1",
    provenance: {
      content: {
        supplier_id: "acme-test",
        external_record_id: "P-1",
        source_path: "$.title",
        run_id: "ssrun_1",
        observed_at: T,
        status: "valid",
      },
    },
    ...over,
  }
}

const errorsOf = (r: ReturnType<typeof validateProduct>) =>
  r.ok ? [] : r.quarantine.errors.map((e) => `${e.code}@${e.path}`)

describe("validateProduct", () => {
  it("normalises a valid product and marks provenance as normalised", () => {
    const r = validateProduct(product(), rules, 1)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.content["de-DE"]).toEqual({
      title: "Tasse",
      description: "Eine gute Tasse",
    })
    expect(r.value.attributes).toEqual([
      { key: "weight", value: "300", unit: "g", original: "0,3 kg" },
    ])
    expect(r.value.variants[0]).toMatchObject({
      gtin: "4006381333931",
      sku: "ACME-P1-S",
      quantity: 7,
    })
    expect(r.value.provenance.content?.status).toBe("normalised")
  })

  it("rejects unknown fields and missing required ones (strict schema)", () => {
    expect(
      errorsOf(validateProduct(product({ colour: "red" } as any), rules))
    ).toEqual(["schema_invalid@"])
    const { observed_at: _o, ...noTime } = product()
    expect(errorsOf(validateProduct(noTime, rules))).toEqual([
      "missing_required@observed_at",
    ])
    expect(errorsOf(validateProduct(product({ variants: [] }), rules))).toEqual(
      ["schema_invalid@variants"]
    )
    expect(errorsOf(validateProduct("nope", rules))).toEqual([
      "schema_invalid@",
    ])
    expect(
      errorsOf(validateProduct(product({}, { quantity: "7" }), rules))
    ).toEqual(["schema_invalid@variants.0.quantity"])
    expect(
      errorsOf(
        validateProduct(
          product({ images: Array(51).fill("https://img.example.test/a.jpg") }),
          rules
        )
      )
    ).toEqual(["too_long@images"])
  })

  it("identity: invalid IDs and another supplier's record are quarantined", () => {
    expect(
      errorsOf(
        validateProduct(product({ external_product_id: "bad id" }), rules)
      )
    ).toContain("invalid_identifier@external_product_id")
    expect(
      errorsOf(
        validateProduct(product({}, { external_variant_id: "-x" }), rules)
      )
    ).toContain("invalid_identifier@variants.0.external_variant_id")
    expect(
      errorsOf(validateProduct(product({}, { sku: "has space" }), rules))
    ).toContain("invalid_identifier@variants.0.sku")
    expect(
      errorsOf(validateProduct(product({ supplier_id: "other-sup" }), rules))
    ).toContain("schema_invalid@supplier_id")
  })

  it("GTIN: an invalid code is dropped, kept in raw_identifiers and never matched", () => {
    const r = validateProduct(product({}, { gtin: "4006381333932" }), rules)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.variants[0].gtin).toBeUndefined()
    expect(r.value.variants[0].raw_identifiers).toEqual({
      gtin: "4006381333932",
    })
    expect(r.warnings.join()).toMatch(/gtin_invalid \(check_digit\)/)
  })

  it("variant mapping: duplicate IDs, SKUs, option sets and combinations", () => {
    const two = (a: object, b: object) =>
      product({
        variants: [
          {
            external_variant_id: "V1",
            sku: "S1",
            options: { Farbe: "rot" },
            attributes: [],
            stock_state: "unknown",
            ...a,
          },
          {
            external_variant_id: "V2",
            sku: "S2",
            options: { Farbe: "blau" },
            attributes: [],
            stock_state: "unknown",
            ...b,
          },
        ] as any,
      })
    expect(
      errorsOf(validateProduct(two({}, { external_variant_id: "V1" }), rules))
    ).toContain("duplicate_external_id@variants.1.external_variant_id")
    expect(errorsOf(validateProduct(two({}, { sku: "S1" }), rules))).toContain(
      "duplicate_sku@variants.1.sku"
    )
    expect(
      errorsOf(validateProduct(two({}, { options: { Größe: "M" } }), rules))
    ).toContain("schema_invalid@variants.1.options")
    expect(
      errorsOf(validateProduct(two({}, { options: { Farbe: "rot" } }), rules))
    ).toContain("schema_invalid@variants.1.options")
    expect(
      errorsOf(validateProduct(two({}, { options: { Farbe: "  " } }), rules))
    ).toContain("missing_required@variants.1.options")
    expect(
      errorsOf(
        validateProduct(
          product({}, { options: { a: "1", b: "2", c: "3", d: "4" } }),
          rules
        )
      )
    ).toContain("schema_invalid@variants.0.options")
    expect(validateProduct(two({}, {}), rules).ok).toBe(true)
  })

  it("currency and prices: ISO, configured, integer minor units > 0", () => {
    expect(
      errorsOf(
        validateProduct(
          product({}, { cost: { currency: "GBP", amount_minor: "100" } }),
          rules
        )
      )
    ).toEqual(["invalid_currency@variants.0.cost"])
    expect(
      validateProduct(
        product({}, { cost: { currency: "USD", amount_minor: "100" } }),
        rules
      ).ok
    ).toBe(true)
    expect(
      errorsOf(
        validateProduct(
          product({}, { cost: { currency: "EUR", amount_minor: "4.50" } }),
          rules
        )
      )
    ).toEqual(["invalid_amount@variants.0.cost"])
    expect(
      errorsOf(
        validateProduct(
          product({}, { rrp: { currency: "EUR", amount_minor: "0" } }),
          rules
        )
      )
    ).toEqual(["invalid_amount@variants.0.rrp"])
  })

  it("stock: quantities validated, unknown kept explicit, conflicts rejected", () => {
    expect(
      errorsOf(validateProduct(product({}, { quantity: -1 }), rules))
    ).toEqual(["invalid_quantity@variants.0.quantity"])
    expect(
      errorsOf(validateProduct(product({}, { quantity: 2.5 }), rules))
    ).toEqual(["invalid_quantity@variants.0.quantity"])
    expect(
      errorsOf(
        validateProduct(
          product({}, { stock_state: "out_of_stock", quantity: 3 }),
          rules
        )
      )
    ).toEqual(["conflicting_stock@variants.0.quantity"])
    expect(
      errorsOf(validateProduct(product({}, { stock_state: "plenty" }), rules))
    ).toEqual(["schema_invalid@variants.0.stock_state"])
    const r = validateProduct(
      product({}, { stock_state: "unknown", quantity: undefined }),
      rules
    )
    expect(r.ok && r.value.variants[0]).toMatchObject({
      stock_state: "unknown",
    })
    expect(r.ok && "quantity" in r.value.variants[0]).toBe(false)
  })

  it("translations: German base required, empty Dutch dropped, bad encoding quarantined", () => {
    expect(
      errorsOf(
        validateProduct(
          product({ content: { "nl-NL": { title: "Mok" } } }),
          rules
        )
      )
    ).toEqual(["missing_base_locale@content.de-DE"])
    expect(
      errorsOf(
        validateProduct(
          product({ content: { "de-DE": { title: "<p> </p>" } } }),
          rules
        )
      )
    ).toEqual(["missing_base_locale@content.de-DE"])
    expect(
      errorsOf(
        validateProduct(
          product({ content: { "de-DE": { title: "T\uD800" } } }),
          rules
        )
      )
    ).toContain("invalid_encoding@content.de-DE.title")
    expect(
      errorsOf(
        validateProduct(
          product({
            content: {
              "de-DE": { title: "T" },
              "fr-FR": { title: "x" },
            } as any,
          }),
          rules
        )
      )
    ).toEqual([])
    // AG8-06: other locales are dropped with a warning, not a quarantine.
    const fr = validateProduct(
      product({
        content: { "de-DE": { title: "T" }, "fr-FR": { title: "x" } } as any,
      }),
      rules
    )
    expect(fr.ok && fr.value.content).toEqual({ "de-DE": { title: "T" } })
    expect(fr.ok && fr.warnings).toContain("content.fr-FR: locale_not_mapped")
    expect(
      errorsOf(
        validateProduct(
          product({
            content: { "de-DE": { title: "T" }, xx: { title: "x" } } as any,
          }),
          rules
        )
      )
    ).toEqual(["schema_invalid@content.xx"])
    const r = validateProduct(
      product({
        content: { "de-DE": { title: "Tasse" }, "nl-NL": { title: " " } },
      }),
      rules
    )
    expect(r.ok && r.value.content["nl-NL"]).toBeUndefined()
    const long = validateProduct(
      product({ content: { "de-DE": { title: "wort ".repeat(60) } } }),
      rules
    )
    expect(
      long.ok && long.value.content["de-DE"]!.title.length
    ).toBeLessThanOrEqual(200)
    expect(long.ok && long.warnings.join()).toMatch(/truncated/)
  })

  it("images: https allow-list only; duplicates removed; more than 10 kept as 10", () => {
    expect(
      errorsOf(
        validateProduct(
          product({ images: ["http://img.example.test/a.jpg"] }),
          rules
        )
      )
    ).toEqual(["image_not_allowed@images.0"])
    expect(
      errorsOf(validateProduct(product({ images: ["/demo/mug.svg"] }), rules))
    ).toEqual(["image_not_allowed@images.0"])
    const many = Array.from(
      { length: 12 },
      (_, i) => `https://img.example.test/${i}.png`
    )
    const r = validateProduct(product({ images: [many[0], ...many] }), rules)
    expect(r.ok && r.value.images).toEqual(many.slice(0, 10))
    expect(
      imageProblem("https://user:pw@img.example.test/a.jpg", rules.image_hosts)
    ).toMatch(/credentials/)
    expect(
      imageProblem("https://img.example.test/a.jpg?x=1", rules.image_hosts)
    ).toMatch(/query/)
    expect(
      imageProblem("https://img.example.test:8443/a.jpg", rules.image_hosts)
    ).toMatch(/port/)
    expect(imageProblem("https://evil.test/a.jpg", rules.image_hosts)).toMatch(
      /allow-list/
    )
    expect(
      imageProblem("https://img.example.test/a.gif", rules.image_hosts)
    ).toMatch(/\.jpg/)
    expect(imageProblem("not a url", rules.image_hosts)).toMatch(/https URL/)
  })

  it("conflicting supplier information inside provenance is refused", () => {
    const p = product()
    p.provenance.content.supplier_id = "other-sup"
    expect(errorsOf(validateProduct(p, rules))).toEqual([
      "schema_invalid@provenance.content.supplier_id",
    ])
  })

  it("is idempotent: validating its own output changes nothing", () => {
    const once = validateProduct(product(), rules)
    if (!once.ok) throw new Error("expected valid")
    const twice = validateProduct(once.value, rules)
    expect(twice.ok && twice.value).toEqual(once.value)
  })
})

describe("validateProductBatch (contract 7.1 rules 4 and 3)", () => {
  it("duplicate external product ID: first wins by feed order", () => {
    const b = validateProductBatch(
      [
        product(),
        product(
          { brand: "Other" },
          { external_variant_id: "P-1-M", sku: "ACME-P1-M" }
        ),
      ],
      rules
    )
    expect(b.valid.map((v) => v.position)).toEqual([1])
    expect(b.valid[0].product.brand).toBe("Acme")
    expect(b.quarantine).toEqual([
      expect.objectContaining({
        position: 2,
        external_record_id: "P-1",
        errors: [expect.objectContaining({ code: "duplicate_external_id" })],
      }),
    ])
  })
  it("a variant ID reused by a later product quarantines the later one", () => {
    const b = validateProductBatch(
      [product(), product({ external_product_id: "P-2" }, { sku: "OTHER" })],
      rules
    )
    expect(b.valid.map((v) => v.product.external_product_id)).toEqual(["P-1"])
    expect(b.quarantine[0].errors[0].path).toBe("variants.external_variant_id")
  })
  it("SKU collision across products quarantines every product involved", () => {
    const b = validateProductBatch(
      [
        product(),
        product(
          { external_product_id: "P-2" },
          { external_variant_id: "P-2-S" }
        ),
        product(
          { external_product_id: "P-3" },
          { external_variant_id: "P-3-S", sku: "FREE" }
        ),
      ],
      rules
    )
    expect(b.valid.map((v) => v.product.external_product_id)).toEqual(["P-3"])
    expect(b.quarantine.map((q) => [q.position, q.errors[0].code])).toEqual([
      [1, "duplicate_sku"],
      [2, "duplicate_sku"],
    ])
  })
  it("keeps invalid records as quarantine with their feed position", () => {
    const b = validateProductBatch([{}, product()], rules)
    expect(b.valid).toHaveLength(1)
    expect(b.quarantine[0]).toMatchObject({
      supplier_id: "acme-test",
      position: 1,
    })
    expect(b.quarantine[0]).not.toHaveProperty("external_record_id")
  })

  it("property: two records share a link only if supplier and external ID match", () => {
    const ids = fc.constantFrom("A", "B", "C", "D")
    fc.assert(
      fc.property(
        fc.array(fc.tuple(ids, fc.constantFrom("acme-test", "other-sup")), {
          maxLength: 12,
        }),
        (list) => {
          const inputs = list.map(([id, sup], i) =>
            product(
              { external_product_id: id, supplier_id: sup },
              { external_variant_id: `${id}-${i}`, sku: `SKU-${i}` }
            )
          )
          const b = validateProductBatch(inputs, rules)
          const kept = b.valid.map((v) => v.product)
          // every kept record belongs to the supplier, IDs are unique, and the
          // first record of each ID (by feed order) is the one kept
          expect(kept.every((p) => p.supplier_id === "acme-test")).toBe(true)
          expect(new Set(kept.map((p) => p.external_product_id)).size).toBe(
            kept.length
          )
          const firstOwn = new Map<string, number>()
          list.forEach(([id, sup], i) => {
            if (sup === "acme-test" && !firstOwn.has(id))
              firstOwn.set(id, i + 1)
          })
          expect(b.valid.map((v) => v.position).sort((x, y) => x - y)).toEqual(
            [...firstOwn.values()].sort((x, y) => x - y)
          )
          expect(b.valid.length + b.quarantine.length).toBe(list.length)
        }
      ),
      { numRuns: 300, seed: 20261129 }
    )
  })
})

describe("observations", () => {
  const stock = {
    supplier_id: "acme-test",
    external_variant_id: "P-1-S",
    stock_state: "in_stock",
    quantity: 4,
    observed_at: T,
    run_id: "r1",
  }
  const cost = {
    supplier_id: "acme-test",
    external_variant_id: "P-1-S",
    cost: { currency: "EUR", amount_minor: "450" },
    cost_includes_vat: false,
    observed_at: T,
    run_id: "r1",
  }
  it("stock: valid, unknown without quantity, invalid quantity, conflict, bad shape", () => {
    expect(validateStockObservation(stock, rules)).toMatchObject({
      ok: true,
      value: { quantity: 4 },
    })
    const u = validateStockObservation(
      { ...stock, stock_state: "unknown", quantity: undefined },
      rules
    )
    expect(u.ok && u.value).not.toHaveProperty("quantity")
    expect(
      validateStockObservation({ ...stock, quantity: -2 }, rules)
    ).toMatchObject({
      ok: false,
      quarantine: { errors: [{ code: "invalid_quantity" }] },
    })
    expect(
      validateStockObservation({ ...stock, stock_state: "out_of_stock" }, rules)
    ).toMatchObject({
      ok: false,
      quarantine: {
        external_record_id: "P-1-S",
        errors: [{ code: "conflicting_stock" }],
      },
    })
    expect(
      validateStockObservation({ ...stock, extra: 1 }, rules, 3)
    ).toMatchObject({ ok: false, quarantine: { position: 3 } })
    expect(
      validateStockObservation({ ...stock, supplier_id: "other-sup" }, rules).ok
    ).toBe(false)
    expect(
      validateStockObservation({ ...stock, source_sequence: "bad seq" }, rules)
        .ok
    ).toBe(false)
  })
  it("cost: valid, rrp optional, invalid currency and amount", () => {
    expect(validateCostObservation(cost, rules)).toMatchObject({
      ok: true,
      value: { cost: { amount_minor: "450" } },
    })
    expect(
      validateCostObservation(
        { ...cost, rrp: { currency: "EUR", amount_minor: "999" } },
        rules
      )
    ).toMatchObject({ ok: true, value: { rrp: { amount_minor: "999" } } })
    expect(
      validateCostObservation(
        { ...cost, cost: { currency: "XXX", amount_minor: "1" } },
        rules
      )
    ).toMatchObject({
      ok: false,
      quarantine: { errors: [{ code: "invalid_currency" }] },
    })
    expect(
      validateCostObservation(
        { ...cost, cost: { currency: "EUR", amount_minor: "-1" } },
        rules
      )
    ).toMatchObject({
      ok: false,
      quarantine: { errors: [{ code: "invalid_amount" }] },
    })
    expect(
      validateCostObservation(
        { ...cost, rrp: { currency: "EUR", amount_minor: "x" } },
        rules
      ).ok
    ).toBe(false)
    expect(
      validateCostObservation({ ...cost, cost_includes_vat: undefined }, rules)
    ).toMatchObject({
      ok: false,
      quarantine: { errors: [{ code: "missing_required" }] },
    })
  })
})

describe("review AG-004-08 regressions", () => {
  it("AG8-07: brand, manufacturer, category_ref over 120 are quarantined, not cut", () => {
    expect(
      errorsOf(validateProduct(product({ brand: "b".repeat(121) }), rules))
    ).toEqual(["too_long@brand"])
    expect(
      errorsOf(
        validateProduct(product({ manufacturer: "m".repeat(121) }), rules)
      )
    ).toEqual(["too_long@manufacturer"])
    expect(
      errorsOf(
        validateProduct(product({ category_ref: "c".repeat(121) }), rules)
      )
    ).toEqual(["too_long@category_ref"])
    const ok = validateProduct(product({ brand: "b".repeat(120) }), rules)
    expect(ok.ok && ok.value.brand).toHaveLength(120)
  })
  it("AG8-05: a quarantined first record still reserves its IDs", () => {
    const bad = product({ images: ["http://img.example.test/a.jpg"] })
    const b = validateProductBatch([bad, product()], rules)
    expect(b.valid).toEqual([])
    expect(b.quarantine.map((q) => [q.position, q.errors[0].code])).toEqual([
      [1, "image_not_allowed"],
      [2, "duplicate_external_id"],
    ])
    const v = validateProductBatch(
      [bad, product({ external_product_id: "P-9" })],
      rules
    )
    expect(v.valid).toEqual([])
    expect(v.quarantine[1].errors[0].path).toBe("variants.external_variant_id")
    const twice = validateProductBatch([bad, { ...bad }], rules)
    expect(twice.quarantine[1].errors.map((e) => e.code)).toContain(
      "duplicate_external_id"
    )
  })
  it("AG8-01/02: canonical attributes are not re-parsed from text", () => {
    const r = validateProduct(
      product({
        attributes: [
          { key: "weight", value: "1.500 g", original: "1.500 g" },
          { key: "size", value: "18 M", original: "18 M" },
          { key: "weight", value: "1500", unit: "g", original: "1.500 g" },
        ],
      }),
      rules
    )
    expect(r.ok && r.value.attributes).toEqual([
      { key: "weight", value: "1.500 g", original: "1.500 g" },
      { key: "size", value: "18 M", original: "18 M" },
      { key: "weight", value: "1500", unit: "g", original: "1.500 g" },
    ])
  })
})
