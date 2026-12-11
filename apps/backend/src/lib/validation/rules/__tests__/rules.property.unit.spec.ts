import fc from "fast-check"
import { CHECKS, type CheckId } from "../../checks"
import { validInputs } from "../../__fixtures__/inputs"
import type {
  CheckResult,
  CheckStatus,
  ImageFact,
  ValidationInputs,
} from "../../types"
import { evaluateRules, readiness } from "../index"

/**
 * Property tests: input order never matters, removing evidence never makes a
 * check eligible, every check is returned exactly once, readiness never
 * reports a pass over a failing mandatory check.
 */

const ELIGIBLE = (s: CheckStatus) =>
  s === "passed" || s === "passed_with_warnings"
const NOW = "2026-12-11T12:00:00.000Z"
const base = validInputs()
const statuses = (i: ValidationInputs) =>
  Object.fromEntries(evaluateRules(i).map((r) => [r.check_id, r.status]))

const imageArb: fc.Arbitrary<ImageFact> = fc.oneof(
  fc.constant(base.images[0]),
  fc.record({
    url: fc.constantFrom(
      "https://a.example.test/1.jpg",
      "https://b.example.test/2.png"
    ),
    kind: fc.constant("remote" as const),
    outcome: fc.constantFrom(
      "ok",
      "host_not_allowed",
      "unreachable",
      "unsafe",
      "too_large",
      "bad_format",
      "not_checked"
    ) as fc.Arbitrary<ImageFact["outcome"]>,
    format: fc.constantFrom(
      "jpeg",
      "png",
      "webp",
      "avif",
      "svg",
      null
    ) as fc.Arbitrary<ImageFact["format"]>,
    width: fc.option(fc.integer({ min: 100, max: 7000 }), { nil: null }),
    height: fc.option(fc.integer({ min: 100, max: 7000 }), { nil: null }),
    bytes: fc.option(fc.integer({ min: 1, max: 8_000_000 }), { nil: null }),
    checked_at: fc.constant(NOW),
  })
)

const variantArb = (
  n: number
): fc.Arbitrary<ValidationInputs["variants"][number]> =>
  fc.record({
    id: fc.constant(`variant_${n}`),
    sku: fc.constantFrom("SYN-1", "SYN-2", "bad sku", null),
    manage_inventory: fc.boolean(),
    allow_backorder: fc.boolean(),
    options: fc.constantFrom<Record<string, string>>(
      { Farbe: "Blau" },
      { Farbe: "Rot" },
      { Farbe: " " },
      { Groesse: "L" }
    ),
    shown_options: fc.constantFrom(
      { "de-DE": { Farbe: "Blau" }, "nl-NL": { Kleur: "Blauw" } },
      { "de-DE": { Farbe: "Rot" }, "nl-NL": { Kleur: "Rood" } }
    ),
  })

const priceArb = fc.record({
  variant_id: fc.constantFrom("variant_1", "variant_2"),
  market: fc.constantFrom("nl", "de") as fc.Arbitrary<"nl" | "de">,
  price: fc.record({
    currency: fc.constantFrom("EUR", "USD"),
    amount_minor: fc.constantFrom("4840", "0", "-1", "abc", "100"),
  }),
  includes_vat: fc.constantFrom(true, false, null),
})

const attArb = fc.record({
  id: fc.uuid(),
  kind: fc.constantFrom("safety", "legal", "ip") as fc.Arbitrary<
    "safety" | "legal" | "ip"
  >,
  decision: fc.constantFrom("confirmed", "rejected") as fc.Arbitrary<
    "confirmed" | "rejected"
  >,
  reason_code: fc.constant("r"),
  catalogue_hash: fc.constantFrom(base.catalogue_hash, "f".repeat(64)),
  decided_by: fc.constant("user_1"),
  decided_at: fc.constant(NOW),
})

const supplierVariantArb = (n: number) =>
  fc.record({
    external_variant_id: fc.constant(`ext_${n}`),
    variant_id: fc.constantFrom("variant_1", "variant_2", null),
    sku: fc.constant("SYN-1"),
    stock_run_id: fc.constantFrom<string | null>("run_1", null),
    cost_run_id: fc.constantFrom<string | null>("run_1", null),
    gtin: fc.constantFrom("4006381333931", "4006381333932", null, "12345"),
    stock_state: fc.constantFrom(
      "in_stock",
      "out_of_stock",
      "unknown",
      null
    ) as fc.Arbitrary<
      ValidationInputs["supplier_variants"][number]["stock_state"]
    >,
    stock_observed_at: fc.constantFrom(NOW, "2026-12-01T00:00:00.000Z", null),
    stock_stale: fc.constantFrom(true, false, null),
    cost: fc.constant({ currency: "EUR", amount_minor: "1500" }),
    cost_includes_vat: fc.constant(false),
    cost_status: fc.constant("valid" as const),
    cost_observed_at: fc.constantFrom(NOW, null),
  })

const inputsArb: fc.Arbitrary<ValidationInputs> = fc
  .record({
    images: fc.array(imageArb, { maxLength: 4 }),
    variants: fc
      .tuple(variantArb(1), variantArb(2))
      .chain(([a, b]) => fc.constantFrom([a], [a, b], [] as (typeof a)[])),
    prices: fc.array(priceArb, { maxLength: 6 }),
    attestations: fc.array(attArb, { maxLength: 6 }),
    supplier_variants: fc
      .tuple(supplierVariantArb(1), supplierVariantArb(2))
      .chain(([a, b]) =>
        fc.constantFrom<ValidationInputs["supplier_variants"]>([a], [a, b])
      ),
    quality_score: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
    category_ids: fc.constantFrom<string[]>([], ["pcat_1"]),
    open_match_ids: fc.constantFrom<string[]>([], ["m1", "m2"]),
    storefront_image_hosts: fc.constantFrom<string[]>(
      [],
      ["a.example.test"],
      ["a.example.test", "b.example.test"]
    ),
  })
  .map((p) => validInputs(p as unknown as Partial<ValidationInputs>))

const shuffled = <T>(xs: T[]) =>
  fc.shuffledSubarray(xs, { minLength: xs.length, maxLength: xs.length })

describe("order independence", () => {
  const permutation = inputsArb.chain((i) =>
    fc
      .record({
        images: shuffled(i.images),
        variants: shuffled(i.variants),
        prices: shuffled(i.prices),
        attestations: shuffled(i.attestations),
        supplier_variants: shuffled(i.supplier_variants),
        cost_inputs: shuffled(i.cost_inputs),
        shipping_options: shuffled(i.shipping_options),
        category_ids: shuffled(i.category_ids),
        open_match_ids: shuffled(i.open_match_ids),
        other_texts: shuffled(i.other_texts),
      })
      .map((p) => [i, { ...i, ...p }] as const)
  )

  it("order of variants, images, prices, attestations and others does not change any status", () => {
    fc.assert(
      fc.property(permutation, ([a, b]) => {
        expect(statuses(b)).toEqual(statuses(a))
      }),
      { numRuns: 300 }
    )
  })
})

describe("evaluateRules", () => {
  it("returns each expected check exactly once, in catalogue order, for any input", () => {
    const expected = (Object.keys(CHECKS) as CheckId[]).filter(
      (id) => !id.startsWith("commercial.") && id !== "readiness.all_mandatory"
    )
    fc.assert(
      fc.property(inputsArb, (i) => {
        expect(evaluateRules(i).map((r) => r.check_id)).toEqual(expected)
      }),
      { numRuns: 200 }
    )
  })

  it("optional checks only pass or warn for any input", () => {
    fc.assert(
      fc.property(inputsArb, (i) => {
        for (const r of evaluateRules(i).filter((x) => !x.mandatory))
          expect(ELIGIBLE(r.status)).toBe(true)
      }),
      { numRuns: 200 }
    )
  })
})

/** Each step drops evidence from the input. */
const REMOVALS: ((i: ValidationInputs) => ValidationInputs)[] = [
  (i) => ({ ...i, quality_score: null }),
  (i) => ({ ...i, research: null }),
  (i) => ({ ...i, images: [] }),
  // Facts about remote images are the evidence; the images themselves stay.
  (i) => ({
    ...i,
    images: i.images.map((m) =>
      m.kind === "remote"
        ? {
            ...m,
            outcome: "not_checked" as const,
            format: null,
            width: null,
            height: null,
            bytes: null,
          }
        : m
    ),
  }),
  // Drop every row of one variant and market (a lone row is not the evidence).
  (i) => ({
    ...i,
    prices: i.prices.filter(
      (p) =>
        !i.prices[0] ||
        p.variant_id !== i.prices[0].variant_id ||
        p.market !== i.prices[0].market
    ),
  }),
  (i) => ({ ...i, prices: [] }),
  (i) => ({ ...i, attestations: [] }),
  // Drop every attestation of one kind.
  (i) => ({
    ...i,
    attestations: i.attestations.filter(
      (a) => a.kind !== i.attestations[0]?.kind
    ),
  }),
  (i) => ({ ...i, cost_inputs: [] }),
  (i) => ({ ...i, shipping_options: [] }),
  (i) => ({ ...i, content: { ...i.content, "nl-NL": null } }),
  (i) => ({ ...i, content: { ...i.content, "de-DE": null } }),
  (i) => ({ ...i, supplier_variants: [] }),
  (i) => ({
    ...i,
    supplier_variants: i.supplier_variants.map((v) => ({
      ...v,
      stock_observed_at: null,
    })),
  }),
  (i) => ({
    ...i,
    supplier_variants: i.supplier_variants.map((v) => ({
      ...v,
      cost_observed_at: null,
    })),
  }),
  (i) => ({ ...i, supplier: { ...i.supplier, runs: [] } }),
  (i) => ({ ...i, variants: [] }),
  (i) => ({ ...i, link: { ...i.link, content_hash: null, last_run_id: null } }),
]

describe("removing evidence", () => {
  it("never makes a check eligible that was not", () => {
    fc.assert(
      fc.property(inputsArb, fc.nat(REMOVALS.length - 1), (i, n) => {
        const before = statuses(i)
        const after = statuses(REMOVALS[n](i))
        for (const id of Object.keys(before)) {
          if (ELIGIBLE(after[id] as CheckStatus)) {
            expect({ id, was: before[id] }).toEqual({
              id,
              was: expect.stringMatching(/^passed/),
            })
          }
        }
      }),
      { numRuns: 400 }
    )
  })
})

describe("readiness", () => {
  const manual = (status: CheckStatus): CheckResult[] =>
    (
      [
        "commercial.no_pending_alert",
        "commercial.margin",
        "commercial.no_promotion",
      ] as const
    ).map((id) => ({
      check_id: id,
      stage: 6,
      mandatory: true,
      status,
      evidence: "estimated",
      details: {},
      message: "hand-made",
    }))

  it("is never a pass when a mandatory check is not passed", () => {
    const commercialArb = fc.constantFrom<CheckStatus>(
      "passed",
      "passed_with_warnings",
      "failed",
      "blocked",
      "requires_owner_approval"
    )
    fc.assert(
      fc.property(inputsArb, commercialArb, fc.boolean(), (i, c, dropOne) => {
        let results = [...evaluateRules(i), ...manual(c)]
        if (dropOne) results = results.slice(1)
        const anyBad = results.some((r) => r.mandatory && !ELIGIBLE(r.status))
        const { status, result } = readiness(results)
        expect(result.status).toBe(status)
        if (anyBad || dropOne) {
          expect(ELIGIBLE(status)).toBe(false)
        } else {
          expect(ELIGIBLE(status)).toBe(true)
        }
      }),
      { numRuns: 300 }
    )
  })

  it("does not depend on the order of results", () => {
    fc.assert(
      fc.property(inputsArb, (i) => {
        const results = [...evaluateRules(i), ...manual("passed")]
        return fc.assert(
          fc.property(shuffled(results), (s) => {
            expect(readiness(s).status).toBe(readiness(results).status)
          }),
          { numRuns: 3 }
        )
      }),
      { numRuns: 30 }
    )
  })
})
