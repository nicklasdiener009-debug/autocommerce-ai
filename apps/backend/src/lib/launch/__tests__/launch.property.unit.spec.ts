import fc from "fast-check"
import { evidenceHash } from "../evidence"
import { productStatusAfter, publicationPlan, rollbackPlan } from "../plan"
import { isLaunchReady, readiness } from "../readiness"
import type {
  EvidenceInputs,
  Market,
  PublicationEvent,
  ReadinessInputs,
  StorePrice,
  StoreState,
} from "../types"
import { readyInputs, store } from "../__fixtures__/inputs"

/**
 * Property tests (brief AG-007-03, product-lifecycle.md section 9): input
 * order never changes readiness or the hash; unknown or missing input never
 * gives ready; a plan never names another store; the status is draft exactly
 * when no store is live.
 */

const MARKETS = ["nl", "de"] as const
const VARIANTS = ["variant_1", "variant_2", "variant_3"]
const STORES = ["store_a", "store_b", "store_c"]

const market = fc.constantFrom<Market>(...MARKETS)
const amount = fc.oneof(
  fc.bigInt({ min: 1n, max: 10n ** 9n }).map(String),
  fc.constantFrom("0", "", "12.5", "-1")
)
const priceArb: fc.Arbitrary<StorePrice> = fc.record({
  variant_id: fc.constantFrom(...VARIANTS),
  market,
  amount,
  currency: fc.constant("eur" as const),
  tax_inclusive: fc.boolean(),
})
const storeState: fc.Arbitrary<StoreState> = fc.record({
  linked: fc.boolean(),
  prices: fc.array(priceArb, { maxLength: 6 }),
})
const triBool = fc.constantFrom(true, false, null)

const inputsArb: fc.Arbitrary<ReadinessInputs> = fc.record({
  store: fc
    .record({
      publication_enabled: fc.boolean(),
      restart_required: fc.boolean(),
    })
    .map((p) => store(p)),
  store_setup_ok: triBool,
  variant_ids: fc.uniqueArray(fc.constantFrom(...VARIANTS), { maxLength: 3 }),
  markets: fc.uniqueArray(market, { maxLength: 2 }),
  prices: fc.array(priceArb, { maxLength: 8 }),
  stock_fresh: triBool,
  cost_fresh: triBool,
  shipping_option_markets: fc.option(fc.uniqueArray(market, { maxLength: 2 }), {
    nil: null,
  }),
  open_duplicate_matches: fc.option(fc.integer({ min: -1, max: 2 }), {
    nil: null,
  }),
})

/** The same list in another order. */
const shuffled = <T>(list: readonly T[]) =>
  fc
    .array(fc.nat(), { minLength: list.length, maxLength: list.length })
    .map((keys) =>
      list
        .map((x, n) => [keys[n], n, x] as const)
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
        .map(([, , x]) => x)
    )

const reorder = (i: ReadinessInputs) =>
  fc
    .tuple(
      shuffled(i.variant_ids),
      shuffled(i.markets),
      shuffled(i.prices),
      shuffled(i.shipping_option_markets ?? [])
    )
    .map(([variant_ids, markets, prices, ship]) => ({
      ...i,
      variant_ids,
      markets,
      prices,
      shipping_option_markets: i.shipping_option_markets === null ? null : ship,
    }))

describe("launch rules: properties", () => {
  it("input order never changes readiness", () => {
    fc.assert(
      fc.property(
        inputsArb.chain((i) => fc.tuple(fc.constant(i), reorder(i))),
        ([a, b]) => {
          expect(readiness(b)).toEqual(readiness(a))
        }
      ),
      { numRuns: 500 }
    )
  })

  it("input order never changes the evidence hash", () => {
    const evidence: fc.Arbitrary<EvidenceInputs> = fc.record({
      link_id: fc.constantFrom("splink_1", "splink_2"),
      store_id: fc.constantFrom(...STORES),
      validation_run_id: fc.constantFrom("vrun_1", "vrun_2"),
      prices: fc.array(
        priceArb.chain((p) =>
          fc
            .integer({ min: -5000, max: 9000 })
            .map((margin_bp) => ({ ...p, margin_bp }))
        ),
        { maxLength: 6 }
      ),
      catalogue_hash: fc.constantFrom("a".repeat(64), "b".repeat(64)),
    })
    fc.assert(
      fc.property(
        evidence.chain((e) =>
          fc.tuple(
            fc.constant(e),
            shuffled(e.prices).map((prices) => ({ ...e, prices }))
          )
        ),
        ([a, b]) => {
          expect(evidenceHash(b)).toBe(evidenceHash(a))
        }
      )
    )
  })

  it("unknown or missing input never gives ready", () => {
    // Replace one input of a ready set with null or remove it.
    const keys = [
      "store",
      "store_setup_ok",
      "variant_ids",
      "markets",
      "prices",
      "stock_fresh",
      "cost_fresh",
      "shipping_option_markets",
      "open_duplicate_matches",
    ] as const
    fc.assert(
      fc.property(
        fc.constantFrom(...keys),
        fc.constantFrom(null, undefined),
        (key, value) => {
          const i = { ...readyInputs(), [key]: value } as ReadinessInputs
          const results = readiness(i)
          expect(isLaunchReady(results)).toBe(false)
          expect(results.some((r) => r.status === "unknown")).toBe(true)
        }
      )
    )
  })

  it("any unknown result means not ready, and ready means every check ready", () => {
    fc.assert(
      fc.property(inputsArb, (i) => {
        const results = readiness(i)
        if (results.some((r) => r.status !== "ready"))
          expect(isLaunchReady(results)).toBe(false)
        else expect(isLaunchReady(results)).toBe(true)
        for (const r of results)
          expect(r.reason === null).toBe(r.status === "ready")
      })
    )
  })

  it("a publication plan never names another store", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STORES),
        storeState,
        storeState,
        fc.array(fc.constantFrom(...STORES), { maxLength: 4 }),
        (store_id, before, intended, others) => {
          const plan = publicationPlan(before, intended, {
            store_id,
            other_live_store_ids: others,
          })
          for (const step of plan)
            if ("store_id" in step) expect(step.store_id).toBe(store_id)
          expect(plan[plan.length - 1].kind).toBe("set_product_status")
          expect(
            plan.filter((s) => s.kind === "set_product_status")
          ).toHaveLength(1)
        }
      )
    )
  })

  it("a rollback plan names only the event's store and restores its state", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STORES),
        storeState,
        storeState,
        fc.array(fc.constantFrom(...STORES), { maxLength: 4 }),
        (store_id, before, current, others) => {
          const event = {
            store_id,
            status: "applied",
            before: { product_status: "draft", store: before },
          } as Pick<PublicationEvent, "store_id" | "status" | "before">
          const plan = rollbackPlan(event, current, others)!
          for (const step of plan)
            if ("store_id" in step) expect(step.store_id).toBe(store_id)
          // Applying the plan to the current state gives the before state.
          const links = plan.filter(
            (s) => s.kind === "link_store" || s.kind === "unlink_store"
          )
          const linked =
            links.length === 0 ? current.linked : links[0].kind === "link_store"
          expect(linked).toBe(before.linked)
        }
      )
    )
  })

  it("the status is draft exactly when no store is live", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STORES),
        storeState,
        storeState,
        fc.array(fc.constantFrom(...STORES), { maxLength: 4 }),
        (store_id, before, intended, others) => {
          const plan = publicationPlan(before, intended, {
            store_id,
            other_live_store_ids: others,
          })
          const anyLive = intended.linked || others.some((s) => s !== store_id)
          expect(plan[plan.length - 1]).toEqual({
            kind: "set_product_status",
            status: anyLive ? "published" : "draft",
          })
        }
      )
    )
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...STORES)), (live) => {
        expect(productStatusAfter(live) === "draft").toBe(live.length === 0)
      })
    )
  })

  it("applying a plan's price steps to before gives the intended prices", () => {
    // Only for intended states with one row per variant and market.
    const key = (p: StorePrice) => `${p.variant_id}|${p.market}`
    fc.assert(
      fc.property(storeState, storeState, (before, intendedRaw) => {
        const uniq = (s: StoreState) => ({
          ...s,
          prices: [...new Map(s.prices.map((p) => [key(p), p])).values()],
        })
        const b = uniq(before)
        const intended = uniq(intendedRaw)
        const rows = new Map(b.prices.map((p) => [key(p), p]))
        for (const step of publicationPlan(b, intended, {
          store_id: "store_a",
          other_live_store_ids: [],
        })) {
          if (step.kind === "remove_store_prices")
            for (const k of [...rows.keys()])
              if (step.variant_ids.includes(rows.get(k)!.variant_id))
                rows.delete(k)
          if (step.kind === "set_store_prices")
            for (const p of step.prices) rows.set(key(p), p)
        }
        const sort = (l: StorePrice[]) =>
          [...l].sort((x, y) => (key(x) < key(y) ? -1 : 1))
        expect(sort([...rows.values()])).toEqual(sort(intended.prices))
      })
    )
  })
})
