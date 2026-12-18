import type { ValidationInputs } from "../../../validation/types"
import { evaluateContentGate, type ProductContentFacts } from "../content-gate"
import { requireContentReady } from "../publish"

/** AG-007-22: content gate of a publication (pure rules and the gate call). */

// loadInputs calls buildInputs; the gate call is checked with it stubbed.
jest.mock("../state", () => ({
  ...jest.requireActual("../state"),
  loadInputs: async (d: any) => {
    const raw = await d.validation.source.load()
    return { raw, inputs: raw.__inputs }
  },
}))

const NL_TITLE = "Keramische koffiemok met handvat"
const NL_DESC =
  "Deze stevige mok van keramiek houdt je koffie lang warm en is geschikt voor de vaatwasser."
const DE_TITLE = "Keramik Kaffeebecher mit Henkel"
const DE_DESC =
  "Dieser stabile Becher aus Keramik hält deinen Kaffee lange warm und ist spülmaschinenfest."

const good = (over: Record<string, unknown> = {}): ValidationInputs =>
  ({
    link_id: "link_1",
    product_id: "prod_1",
    content: {
      "nl-NL": { title: NL_TITLE, description: NL_DESC },
      "de-DE": { title: DE_TITLE, description: DE_DESC },
    },
    other_texts: [],
    variants: [{ id: "v1" }],
    prices: [
      {
        variant_id: "v1",
        market: "nl",
        price: { currency: "EUR", amount_minor: "1995" },
        includes_vat: true,
      },
    ],
    supplier_variants: [
      { variant_id: "v1", external_variant_id: "e1", gtin: "4006381333931" },
    ],
    ...over,
  }) as unknown as ValidationInputs

const goodFacts = (): ProductContentFacts => ({
  images: [{ url: "/demo/mug.svg", alt: "Witte keramische mok" }],
  variants: [
    { id: "v1", weight_g: 350, length_mm: 120, width_mm: 90, height_mm: 100 },
  ],
})

const store = { market: "nl" as const }
const codes = (
  i: ValidationInputs,
  f: ProductContentFacts | null = goodFacts()
) => evaluateContentGate(i, f, store).map((r) => r.code)
const withContent = (nl: Record<string, string>, de?: Record<string, string>) =>
  good({
    content: {
      "nl-NL": { title: NL_TITLE, description: NL_DESC, ...nl },
      "de-DE": { title: DE_TITLE, description: DE_DESC, ...de },
    },
  })

describe("content gate rules", () => {
  it("passes complete, clean content", () => {
    expect(codes(good())).toEqual([])
  })

  it("requires title and description in both locales", () => {
    const i = good({
      content: { "nl-NL": { title: "  ", description: null }, "de-DE": null },
    })
    expect(evaluateContentGate(i, goodFacts(), store)).toEqual(
      expect.arrayContaining([
        { code: "title_missing", field: "nl-NL.title" },
        { code: "description_missing", field: "nl-NL.description" },
        { code: "title_missing", field: "de-DE.title" },
        { code: "description_missing", field: "de-DE.description" },
      ])
    )
  })

  it("refuses too short title and description", () => {
    expect(
      codes(withContent({ title: "Mok", description: "Mooie mok." }))
    ).toEqual(["description_too_short", "title_too_short"])
  })

  it("flags English left over and identical texts in both locales", () => {
    expect(
      codes(
        withContent({
          description:
            "This is the perfect mug for your coffee and tea, made from the best clay.",
        })
      )
    ).toContain("text_in_english")
    expect(codes(withContent({}, { description: NL_DESC }))).toContain(
      "description_same_in_both_locales"
    )
  })

  it("flags supplier boilerplate", () => {
    for (const t of [
      "Lorem ipsum dolor sit amet, consectetur adipiscing elit sed do.",
      "Package includes: 1 x mok. Stevige keramische mok voor dagelijks gebruik.",
      "Stevige keramische mok voor dagelijks gebruik, bestel bij AliExpress nu.",
    ])
      expect(codes(withContent({ description: t }))).toContain(
        "supplier_boilerplate"
      )
  })

  it("flags health, best-price and discount claims in any text, per language", () => {
    expect(
      codes(
        withContent({
          description: NL_DESC + " Verlicht de pijn in je handen.",
        })
      )
    ).toContain("claim_health")
    expect(
      codes(withContent({}, { description: DE_DESC + " Heilt Kopfschmerzen." }))
    ).toContain("claim_health")
    expect(
      codes(withContent({ description: NL_DESC + " Altijd de laagste prijs." }))
    ).toContain("claim_best_price")
    expect(
      codes(
        withContent(
          {},
          {
            description:
              DE_DESC + " Zum besten Preis? Bester Preis garantiert.",
          }
        )
      )
    ).toContain("claim_best_price")
    for (const t of [
      " Nu 20% korting!",
      " Jetzt 20% Rabatt.",
      " Statt €29,95 nur heute.",
      " Sale: nu voor €9",
    ])
      expect(codes(withContent({ description: NL_DESC + t }))).toContain(
        "claim_discount"
      )
    // Everyday words are not claims.
    expect(
      codes(
        withContent({
          description: NL_DESC + " Wasbaar op 30 graden, 2 stuks.",
        })
      )
    ).toEqual([])
  })

  it("screens other texts (subtitle) but never echoes text", () => {
    const i = good({
      other_texts: [
        { locale: "nl-NL", field: "subtitle", text: "Nu 10% korting" },
      ],
    })
    const r = evaluateContentGate(i, goodFacts(), store)
    expect(r).toContainEqual({
      code: "claim_discount",
      field: "nl-NL.subtitle",
    })
    expect(JSON.stringify(r)).not.toContain("10%")
  })

  it("ignores zero-width characters in length checks and alt text", () => {
    const zw = "\u200b".repeat(12)
    expect(
      codes(withContent({ title: zw + "kort", description: NL_DESC }))
    ).toContain("title_too_short")
    expect(
      evaluateContentGate(
        good(),
        { ...goodFacts(), images: [{ url: "/a.jpg", alt: "a\u200b\u200bb" }] },
        store
      )
    ).toContainEqual({ code: "image_alt_missing", field: "image:0" })
  })

  it("stays fast on long whitespace runs after a price word", () => {
    const t = Date.now()
    codes(
      withContent({
        title: NL_TITLE,
        description: NL_DESC + " now" + " ".repeat(5000) + "x",
      })
    )
    expect(Date.now() - t).toBeLessThan(500)
  })

  it("needs an image with alt text", () => {
    expect(codes(good(), { ...goodFacts(), images: [] })).toContain("no_images")
    expect(
      evaluateContentGate(
        good(),
        { ...goodFacts(), images: [{ url: "/a.jpg", alt: " " }] },
        store
      )
    ).toContainEqual({ code: "image_alt_missing", field: "image:0" })
  })

  it("needs a price for the store's market, per variant", () => {
    expect(codes(good({ prices: [] }))).toContain("price_missing")
    expect(
      codes(
        good({
          prices: [
            {
              variant_id: "v1",
              market: "de",
              price: { currency: "EUR", amount_minor: "1995" },
              includes_vat: true,
            },
          ],
        })
      )
    ).toContain("price_missing")
    expect(
      codes(
        good({
          prices: [
            {
              variant_id: "v1",
              market: "nl",
              price: { currency: "EUR", amount_minor: "0" },
              includes_vat: true,
            },
          ],
        })
      )
    ).toContain("price_missing")
  })

  it("needs weight and all dimensions per variant", () => {
    const f = goodFacts()
    expect(
      codes(good(), { ...f, variants: [{ ...f.variants[0], weight_g: null }] })
    ).toEqual(["weight_missing"])
    expect(
      codes(good(), { ...f, variants: [{ ...f.variants[0], height_mm: 0 }] })
    ).toEqual(["dimensions_missing"])
    expect(codes(good(), { ...f, variants: [] })).toEqual([
      "dimensions_missing",
      "weight_missing",
    ])
  })

  it("validates a given GTIN, accepts none", () => {
    const sv = (gtin: string | null) =>
      good({
        supplier_variants: [
          { variant_id: "v1", external_variant_id: "e1", gtin },
        ],
      })
    expect(codes(sv("4006381333932"))).toEqual(["gtin_invalid"])
    expect(codes(sv("abc"))).toEqual(["gtin_invalid"])
    expect(codes(sv(null))).toEqual([])
  })

  it("fails closed when the product facts are unavailable", () => {
    expect(codes(good(), null)).toEqual(
      expect.arrayContaining(["product_facts_unavailable", "weight_missing"])
    )
  })
})

describe("requireContentReady", () => {
  const store2 = {
    id: "s1",
    market: "nl",
    sales_channel_id: "sc",
    price_list_id: "pl",
  } as any
  const depsFor = (
    inputsOrErr: ValidationInputs | Error,
    facts: ProductContentFacts | null | Error
  ) =>
    ({
      validation: {
        source: {
          load: async () => {
            if (inputsOrErr instanceof Error) throw inputsOrErr
            return { link: { product_id: "prod_1" }, __inputs: inputsOrErr }
          },
        },
      },
      catalogue: {
        contentFacts: async () => {
          if (facts instanceof Error) throw facts
          return facts
        },
      },
    }) as any

  it("passes clean content", async () => {
    await expect(
      requireContentReady(depsFor(good(), goodFacts()), "link_1", store2)
    ).resolves.toBeUndefined()
  })

  it("answers 409 content_gate_failed with reasons", async () => {
    await expect(
      requireContentReady(
        depsFor(good(), { ...goodFacts(), images: [] }),
        "link_1",
        store2
      )
    ).rejects.toMatchObject({
      code: "content_gate_failed",
      status: 409,
      details: { reasons: [{ code: "no_images" }] },
    })
  })

  it("answers 409 content_gate_unavailable when reading fails", async () => {
    for (const d of [
      depsFor(new Error("db"), goodFacts()),
      depsFor(good(), new Error("medusa")),
    ])
      await expect(
        requireContentReady(d, "link_1", store2)
      ).rejects.toMatchObject({
        code: "content_gate_unavailable",
        status: 409,
      })
  })
})
