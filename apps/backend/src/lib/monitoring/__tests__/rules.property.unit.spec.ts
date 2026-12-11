import fc from "fast-check"
import { monitor } from "../rules"
import type { Market } from "../../validation/types"
import type { Freshness, LinkInput, ProductStoreInput } from "../types"

/**
 * Property tests (AG-007-08 acceptance 1): the order of the inputs, and of
 * every list inside them, never changes the findings; a product that is not
 * live in a store never gives a finding there.
 */

const MARKETS: Market[] = ["nl", "de"]
const VARIANTS = ["variant_1", "variant_2", "variant_3"]
const freshness = fc.constantFrom<Freshness>("fresh", "stale", "unknown")
const link: fc.Arbitrary<LinkInput> = fc.record({
  link_id: fc.constantFrom("splink_1", "splink_2", "splink_3"),
  eligible: fc.constantFrom(true, false, null),
  reasons: fc.subarray([
    "price_changed",
    "catalogue_changed",
    "no_finished_run",
  ]),
  stock: freshness,
  cost: freshness,
})
const input: fc.Arbitrary<ProductStoreInput> = fc.record({
  product_id: fc.constantFrom("prod_1", "prod_2"),
  store_id: fc.constantFrom("acstore_a", "acstore_b"),
  published: fc.boolean(),
  linked: fc.boolean(),
  variant_ids: fc.subarray(VARIANTS),
  markets: fc.subarray(MARKETS, { minLength: 1 }),
  prices: fc.array(
    fc.record({
      variant_id: fc.constantFrom(...VARIANTS),
      market: fc.constantFrom(...MARKETS),
    }),
    { maxLength: 6 }
  ),
  links: fc.array(link, { maxLength: 3 }),
  setup_problems: fc.option(
    fc.subarray(["price_list_missing", "publishable_key_other_channel"]),
    { nil: null }
  ),
})

const shuffled = <T>(xs: T[], seed: number): T[] => {
  const out = [...xs]
  let s = seed >>> 0 || 1
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0
    const j = s % (i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const shuffleInside = (
  p: ProductStoreInput,
  seed: number
): ProductStoreInput => ({
  ...p,
  variant_ids: shuffled(p.variant_ids, seed),
  markets: shuffled(p.markets, seed + 1),
  prices: shuffled(p.prices, seed + 2),
  links: shuffled(
    p.links.map((l, i) => ({ ...l, reasons: shuffled(l.reasons, seed + i) })),
    seed + 3
  ),
  setup_problems: p.setup_problems && shuffled(p.setup_problems, seed + 4),
})

describe("monitor properties", () => {
  it("input order does not change the findings", () => {
    fc.assert(
      fc.property(
        fc.array(input, { maxLength: 6 }),
        fc.integer(),
        (xs, seed) => {
          const reordered = shuffled(xs, seed).map((p, i) =>
            shuffleInside(p, seed + i)
          )
          expect(monitor(reordered)).toEqual(monitor(xs))
        }
      ),
      { numRuns: 300 }
    )
  })

  it("a product not live in a store gives no finding there", () => {
    fc.assert(
      fc.property(input, (p) => {
        const off = monitor([
          { ...p, published: false },
          { ...p, linked: false },
        ])
        expect(off).toEqual([])
      })
    )
  })

  it("severity is high exactly for store and price findings", () => {
    fc.assert(
      fc.property(fc.array(input, { maxLength: 4 }), (xs) => {
        for (const f of monitor(xs))
          expect(f.severity).toBe(
            f.code === "store_misconfigured" || f.code === "store_price_missing"
              ? "high"
              : "medium"
          )
      })
    )
  })
})
