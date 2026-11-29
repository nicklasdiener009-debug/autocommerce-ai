import fc from "fast-check"
import { bindingHash } from "../lib/checkout/cart-binding"

/**
 * AG7-17 (PROMPT-004 AG-004-02): the cart binding (AG6-03) hashes cents,
 * not Medusa's representation of an amount, and not line order. So the
 * same cart always binds to the same hash, and any change to what the
 * customer pays for changes it.
 */

const RUNS = { numRuns: 300 }
const centsArb = fc.integer({ min: 1, max: 10_000_000 })
const asDecimal = (c: number) =>
  `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, "0")}`

/** The ways Medusa hands us an amount: number, string, BigNumber-like. */
const represent = (c: number, how: number) => {
  const d = asDecimal(c)
  switch (how) {
    case 0:
      return Number(d)
    case 1:
      return d
    case 2:
      return { numeric: Number(d), raw: { value: d }, toString: () => d }
    default:
      return { value: d }
  }
}

const line = fc.record({
  variant: fc.integer({ min: 1, max: 50 }),
  quantity: fc.integer({ min: 1, max: 20 }),
  cents: centsArb,
})
const cartArb = fc.record({
  lines: fc.array(line, { minLength: 1, maxLength: 6 }),
  shippingCents: fc.integer({ min: 0, max: 5_000 }),
})

function cart(
  c: { lines: any[]; shippingCents: number },
  how: number[],
  order: number[]
) {
  const items = c.lines.map((l, i) => ({
    variant_id: `variant_${l.variant}`,
    quantity: l.quantity,
    unit_price: represent(l.cents, how[i % how.length]),
  }))
  return {
    id: "cart_1",
    region_id: "reg_1",
    sales_channel_id: "sc_1",
    currency_code: "eur",
    email: "guest@example.com",
    items: order.map((i) => items[i % items.length]).slice(0, items.length),
    shipping_methods: [
      {
        shipping_option_id: "so_1",
        amount: represent(c.shippingCents, how[0]),
      },
    ],
  }
}

describe("cart binding properties", () => {
  it("does not depend on amount representation or line order", () => {
    fc.assert(
      fc.property(
        cartArb,
        fc.array(fc.integer({ min: 0, max: 3 }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.array(fc.integer({ min: 0, max: 3 }), {
          minLength: 1,
          maxLength: 6,
        }),
        (c, how1, how2) => {
          const identity = c.lines.map((_, i) => i)
          const reversed = [...identity].reverse()
          expect(bindingHash(cart(c, how1, identity))).toBe(
            bindingHash(cart(c, how2, reversed))
          )
        }
      ),
      RUNS
    )
  })

  it("changes when any price, quantity or the shipping amount changes", () => {
    fc.assert(
      fc.property(
        cartArb,
        fc.nat(),
        fc.integer({ min: 0, max: 2 }),
        (c, pick, field) => {
          const identity = c.lines.map((_, i) => i)
          const before = bindingHash(cart(c, [1], identity))
          const changed = structuredClone(c)
          const i = pick % changed.lines.length
          if (field === 0) changed.lines[i].cents += 1
          else if (field === 1) changed.lines[i].quantity += 1
          else changed.shippingCents += 1
          expect(bindingHash(cart(changed, [1], identity))).not.toBe(before)
        }
      ),
      RUNS
    )
  })

  it("sub-cent noise below the rounding point binds to the same cents", () => {
    fc.assert(
      fc.property(centsArb, fc.integer({ min: 0, max: 4 }), (cents, noise) => {
        const base = cart(
          { lines: [{ variant: 1, quantity: 1, cents }], shippingCents: 0 },
          [1],
          [0]
        )
        const noisy = structuredClone(base)
        noisy.items[0].unit_price = `${asDecimal(cents)}${noise}`
        expect(bindingHash(noisy)).toBe(bindingHash(base))
      }),
      RUNS
    )
  })
})
