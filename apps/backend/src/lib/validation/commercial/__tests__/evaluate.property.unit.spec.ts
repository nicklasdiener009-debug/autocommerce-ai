import fc from "fast-check"
import { validInputs } from "../../__fixtures__/inputs"
import type { ValidationInputs } from "../../types"
import { contribution, evaluateCommercial } from ".."

/**
 * Property tests. Gross-price monotonicity holds only without a percentage
 * fee: with one, a price step can raise the rounded-up fee by 1 while the
 * rounded net price does not move (pinned counterexample below).
 */

const money = fc.bigInt({ min: 0n, max: 10n ** 9n })
const price = fc.bigInt({ min: 1n, max: 10n ** 9n })
const bp = fc.bigInt({ min: 0n, max: 10000n })
const vat = fc.constantFrom(2100n, 1900n, 0n)

const args = fc.record({
  gross_price: price,
  vat_bp: vat,
  net_cost: money,
  shipping_cost: money,
  fee_bp: bp,
  fee_fixed: money,
})

const margin = (a: Parameters<typeof contribution>[0]) =>
  BigInt(contribution(a).margin_bp)

describe("contribution properties", () => {
  it("never rises when cost, shipping or a fee rises", () => {
    fc.assert(
      fc.property(
        args,
        fc.constantFrom("net_cost", "shipping_cost", "fee_bp", "fee_fixed"),
        fc.bigInt({ min: 1n, max: 10n ** 6n }),
        (a, key, step) => {
          expect(margin({ ...a, [key]: a[key] + step })).toBeLessThanOrEqual(
            margin(a)
          )
        }
      )
    )
  })

  it("never falls when the price rises and there is no percentage fee", () => {
    fc.assert(
      fc.property(args, fc.bigInt({ min: 1n, max: 10n ** 6n }), (a, step) => {
        const flat = { ...a, fee_bp: 0n }
        expect(
          margin({ ...flat, gross_price: flat.gross_price + step })
        ).toBeGreaterThanOrEqual(margin(flat))
      })
    )
  })

  it("can fall when the price rises with a percentage fee (counterexample)", () => {
    // cost 100, fee 2 %, NL: gross 1000 -> net 826, fee 20, contribution 706,
    // margin trunc(7060000 / 826) = 8547. Gross 1001 -> net 827, fee
    // ceil(20.02) = 21, contribution 706, margin trunc(7060000 / 827) = 8536.
    const a = {
      gross_price: 1000n,
      vat_bp: 2100n,
      net_cost: 100n,
      shipping_cost: 0n,
      fee_bp: 200n,
      fee_fixed: 0n,
    }
    expect(margin(a)).toBe(8547n)
    expect(margin({ ...a, gross_price: 1001n })).toBe(8536n)
  })

  it("returns only integer strings", () => {
    fc.assert(
      fc.property(args, (a) => {
        for (const v of Object.values(contribution(a))) {
          expect(v).toMatch(/^(0|-?[1-9][0-9]*)$/)
        }
      })
    )
  })

  it("keeps contribution = net - cost - shipping - fee exactly", () => {
    fc.assert(
      fc.property(args, (a) => {
        const r = contribution(a)
        expect(BigInt(r.contribution)).toBe(
          BigInt(r.net_price) -
            a.net_cost -
            a.shipping_cost -
            BigInt(r.payment_fee)
        )
      })
    )
  })
})

const priceStr = fc.bigInt({ min: 1n, max: 10n ** 7n }).map(String)
const costStr = fc.bigInt({ min: 0n, max: 10n ** 7n }).map(String)

const inputsArb: fc.Arbitrary<ValidationInputs> = fc
  .record({
    nl: priceStr,
    de: priceStr,
    cost: costStr,
    ship: costStr,
    bp: fc.bigInt({ min: 0n, max: 1000n }).map(String),
    fixed: costStr,
  })
  .map((x) => {
    const v = validInputs()
    return validInputs({
      prices: v.prices.map((p) => ({
        ...p,
        price: { ...p.price, amount_minor: p.market === "nl" ? x.nl : x.de },
      })),
      supplier_variants: [
        {
          ...v.supplier_variants[0],
          cost: { currency: "EUR", amount_minor: x.cost },
        },
      ],
      cost_inputs: v.cost_inputs.map((c) => ({
        ...c,
        value:
          c.kind === "shipping_cost_minor"
            ? x.ship
            : c.kind === "payment_fee_bp"
              ? x.bp
              : x.fixed,
      })),
    })
  })

const shuffle = <T>(arr: T[], seed: number[]): T[] =>
  arr
    .map((v, i) => ({ v, k: seed[i % Math.max(seed.length, 1)] ?? 0, i }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.v)

describe("evaluateCommercial properties", () => {
  it("never passes (cleanly) and never throws on random valid inputs", () => {
    fc.assert(
      fc.property(inputsArb, (i) => {
        const r = evaluateCommercial(i)[1]
        expect(["failed", "passed_with_warnings"]).toContain(r.status)
        expect(r.evidence).toBe("assumed")
        for (const p of r.details.pairs as {
          calculation: Record<string, string>
        }[]) {
          for (const v of Object.values(p.calculation)) {
            expect(v).toMatch(/^(0|-?[1-9][0-9]*)$/)
          }
        }
      })
    )
  })

  it("never gives a pass when a required input is removed", () => {
    const removals: ((i: ValidationInputs) => ValidationInputs)[] = [
      (i) => ({ ...i, prices: [] }),
      (i) => ({ ...i, prices: i.prices.slice(1) }),
      (i) => ({ ...i, supplier_variants: [] }),
      (i) => ({
        ...i,
        supplier_variants: i.supplier_variants.map((s) => ({
          ...s,
          cost: null,
        })),
      }),
      (i) => ({
        ...i,
        supplier_variants: i.supplier_variants.map((s) => ({
          ...s,
          cost_status: null,
        })),
      }),
      (i) => ({
        ...i,
        supplier_variants: i.supplier_variants.map((s) => ({
          ...s,
          cost_includes_vat: null,
        })),
      }),
      (i) => ({
        ...i,
        supplier_variants: i.supplier_variants.map((s) => ({
          ...s,
          cost_observed_at: null,
        })),
      }),
      (i) => ({
        ...i,
        prices: i.prices.map((p) => ({ ...p, includes_vat: null })),
      }),
      (i) => ({ ...i, cost_inputs: [] }),
      (i) => ({ ...i, cost_inputs: i.cost_inputs.slice(1) }),
      (i) => ({ ...i, cost_inputs: i.cost_inputs.slice(0, -1) }),
      (i) => ({ ...i, variants: [] }),
      (i) => ({ ...i, pending_cost_alert_ids: ["alert_1"] }),
    ]
    fc.assert(
      fc.property(
        inputsArb,
        fc.integer({ min: 0, max: removals.length - 1 }),
        (i, n) => {
          const [alert, m] = evaluateCommercial(removals[n](i))
          const bad = (s: string) => s === "failed" || s === "blocked"
          expect(bad(alert.status) || bad(m.status)).toBe(true)
        }
      )
    )
  })

  it("does not depend on the order of its input lists", () => {
    fc.assert(
      fc.property(
        inputsArb,
        fc.array(fc.integer({ min: 0, max: 50 }), {
          minLength: 1,
          maxLength: 12,
        }),
        (i, seed) => {
          const v = validInputs()
          const extra = {
            ...i,
            variants: [...i.variants, { ...v.variants[0], id: "variant_0" }],
            pending_cost_alert_ids: ["z", "a", "m"],
            supplier_variants: [
              ...i.supplier_variants,
              {
                ...i.supplier_variants[0],
                external_variant_id: "ext_0",
                variant_id: "variant_0",
              },
            ],
          }
          const shuffled: ValidationInputs = {
            ...extra,
            variants: shuffle(extra.variants, seed),
            prices: shuffle(extra.prices, seed),
            supplier_variants: shuffle(extra.supplier_variants, seed),
            cost_inputs: shuffle(extra.cost_inputs, seed),
            pending_cost_alert_ids: shuffle(extra.pending_cost_alert_ids, seed),
          }
          expect(evaluateCommercial(shuffled)).toEqual(
            evaluateCommercial(extra)
          )
        }
      )
    )
  })
})
