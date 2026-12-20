import fc from "fast-check"
import {
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
  type InvoiceDocument,
  type OrderFacts,
} from "../document"
import { returnRefundCap } from "../../post-purchase/returns"
import { checkRefundAmount, refundCapacity } from "../../post-purchase/refunds"

/**
 * B181-08: order-level money invariants over 1..50 lines with random seeds.
 * Refund cap per line and per order, goodwill and shipping refund caps,
 * invoice and credit note totals across rate groups, rounding.
 */

const RUNS = { numRuns: 300 }
const RATES = [0, 600, 900, 1900, 2100]
const seller = {} as never

const lineArb = fc.record({
  quantity: fc.integer({ min: 1, max: 9 }),
  total_minor: fc.integer({ min: 0, max: 5_000_00 }),
  rate_bp: fc.constantFrom(...RATES),
})
const linesArb = fc.array(lineArb, { minLength: 1, maxLength: 50 })
const shippingArb = fc.integer({ min: 0, max: 50_00 })

const ordered = (ls: { quantity: number; total_minor: number }[]) =>
  ls.map((l, i) => ({
    order_line_id: `l${i}`,
    quantity: l.quantity,
    total_minor: l.total_minor,
  }))

/** Splits every unit of every line into 1..k returns, in random order. */
const splitReturns = (
  ls: { quantity: number }[],
  cuts: number[]
): { order_line_id: string; quantity: number }[][] => {
  const k = 1 + (cuts[0] % 4)
  const out: { order_line_id: string; quantity: number }[][] = Array.from(
    { length: k },
    () => []
  )
  ls.forEach((l, i) => {
    let left = l.quantity
    for (let r = 0; r < k && left > 0; r++) {
      const q =
        r === k - 1
          ? left
          : Math.min(left, 1 + (cuts[(i + r + 1) % cuts.length] % left))
      out[r].push({ order_line_id: `l${i}`, quantity: q })
      left -= q
    }
  })
  return out.filter((r) => r.length > 0)
}
const cutsArb = fc.array(fc.nat(1000), { minLength: 2, maxLength: 60 })

const factsOf = (
  ls: { quantity: number; total_minor: number; rate_bp: number }[],
  ship: number,
  shipRate: number
): OrderFacts => ({
  display_id: 1,
  created_at: "2026-01-01T00:00:00Z",
  currency_code: "eur",
  locale: "nl-NL",
  buyer: {} as never,
  total_minor: ls.reduce((s, l) => s + l.total_minor, 0) + ship,
  items: ls.map((l, i) => ({
    order_line_id: `l${i}`,
    title: `t${i}`,
    variant_title: null,
    quantity: l.quantity,
    unit_gross_minor: Math.round(l.total_minor / l.quantity),
    gross_minor: l.total_minor,
    rate_bp: l.rate_bp,
  })),
  shipping: [{ name: "ship", gross_minor: ship, rate_bp: shipRate }],
})

describe("return refund cap (per line, per order, shipping)", () => {
  it("successive returns of every unit credit each line total exactly and shipping once", () => {
    fc.assert(
      fc.property(linesArb, shippingArb, cutsArb, (ls, ship, cuts) => {
        const ord = ordered(ls)
        const returns = splitReturns(ls, cuts)
        const earlier: (typeof returns)[number][] = []
        let lines = 0
        let shipping = 0
        for (const r of returns) {
          const cap = returnRefundCap({
            ordered: ord,
            shipping_total_minor: ship,
            earlier,
            lines: r,
          })
          expect(cap.lines_minor).toBeGreaterThanOrEqual(0)
          lines += cap.lines_minor
          shipping += cap.shipping_minor
          earlier.push(r)
        }
        expect(lines).toBe(ls.reduce((s, l) => s + l.total_minor, 0))
        expect(shipping).toBe(ship)
      }),
      RUNS
    )
  })

  it("a partial return never earns shipping and never exceeds its line totals", () => {
    fc.assert(
      fc.property(
        linesArb.filter((ls) => ls.some((l) => l.quantity > 1)),
        shippingArb,
        (ls, ship) => {
          const i = ls.findIndex((l) => l.quantity > 1)
          const cap = returnRefundCap({
            ordered: ordered(ls),
            shipping_total_minor: ship,
            earlier: [],
            lines: [{ order_line_id: `l${i}`, quantity: ls[i].quantity - 1 }],
          })
          expect(cap.shipping_minor).toBe(0)
          expect(cap.max_minor).toBeLessThanOrEqual(ls[i].total_minor)
        }
      ),
      RUNS
    )
  })

  it("with goodwill/other refunds: lines + shipping never exceed the room left in the order, shipping never above shipping paid", () => {
    fc.assert(
      fc.property(
        linesArb,
        shippingArb,
        fc.nat(2_000_000),
        (ls, ship, other) => {
          const ord = ordered(ls)
          const all = ord.map((o) => ({
            order_line_id: o.order_line_id,
            quantity: o.quantity,
          }))
          const cap = returnRefundCap({
            ordered: ord,
            shipping_total_minor: ship,
            earlier: [],
            lines: all,
            other_refunds_minor: other,
          })
          const total = ls.reduce((s, l) => s + l.total_minor, 0) + ship
          expect(cap.shipping_minor).toBeLessThanOrEqual(ship)
          expect(cap.shipping_minor).toBeGreaterThanOrEqual(0)
          // shipping only fills the room left after other refunds and lines
          expect(
            cap.shipping_minor === 0 ||
              cap.lines_minor + cap.shipping_minor + other <= total
          ).toBe(true)
        }
      ),
      RUNS
    )
  })

  it("rejects quantity beyond the line: units over the order never add value", () => {
    fc.assert(
      fc.property(
        linesArb,
        shippingArb,
        fc.integer({ min: 1, max: 20 }),
        (ls, ship, extra) => {
          const ord = ordered(ls)
          const cap = returnRefundCap({
            ordered: ord,
            shipping_total_minor: ship,
            earlier: [],
            lines: [{ order_line_id: "l0", quantity: ls[0].quantity + extra }],
          })
          expect(cap.lines_minor).toBeLessThanOrEqual(ls[0].total_minor)
        }
      ),
      RUNS
    )
  })
})

describe("refund capacity per order", () => {
  it("any sequence of accepted refunds sums to at most the captured money", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_00 }),
        fc.array(fc.integer({ min: 1, max: 2_000_00 }), { maxLength: 50 }),
        (captured, asks) => {
          let committed = 0
          for (const a of asks) {
            const cap = refundCapacity({
              captured_minor: captured,
              provider_refunded_minor: 0,
              committed_minor: committed,
            })
            let ok = true
            try {
              checkRefundAmount(a, cap)
            } catch {
              ok = false
            }
            expect(ok).toBe(a <= cap)
            if (ok) committed += a
            expect(committed).toBeLessThanOrEqual(captured)
          }
        }
      ),
      RUNS
    )
  })
})

describe("invoice and credit notes across rate groups", () => {
  const exactVat = (g: { gross_minor: number; rate_bp: number }) =>
    (g.gross_minor * g.rate_bp) / (10000 + g.rate_bp)

  it("invoice groups add up to the order total; each group splits once within half a cent", () => {
    fc.assert(
      fc.property(
        linesArb,
        shippingArb,
        fc.constantFrom(...RATES),
        (ls, ship, sr) => {
          const f = factsOf(ls, ship, sr)
          const inv = buildInvoiceDocument(f, seller)
          expect(inv.gross_minor).toBe(f.total_minor)
          expect(inv.vat.reduce((s, g) => s + g.gross_minor, 0)).toBe(
            f.total_minor
          )
          expect(new Set(inv.vat.map((g) => g.rate_bp)).size).toBe(
            inv.vat.length
          )
          for (const g of inv.vat) {
            expect(g.net_minor + g.vat_minor).toBe(g.gross_minor)
            expect(Math.abs(g.vat_minor - exactVat(g))).toBeLessThanOrEqual(
              0.5 + 1e-9
            )
          }
          expect(inv.net_minor + inv.vat_minor).toBe(inv.gross_minor)
        }
      ),
      RUNS
    )
  })

  it("any sequence of credit notes (goodwill and shipping included) stays within the invoice per rate, sums to the refunds, and a full credit returns the invoice exactly", () => {
    fc.assert(
      fc.property(
        linesArb,
        shippingArb,
        fc.constantFrom(...RATES),
        fc.array(fc.nat(100), { minLength: 1, maxLength: 30 }),
        fc.boolean(),
        (ls, ship, sr, pcts, preferFirst) => {
          const f = factsOf(ls, ship, sr)
          if (f.total_minor === 0) return
          const inv = buildInvoiceDocument(f, seller)
          const credits: InvoiceDocument[] = []
          let credited = 0
          const step = (amount: number) => {
            const remaining = remainingGroups(inv, credits)
            const returned = preferFirst
              ? [{ rate_bp: ls[0].rate_bp, gross_minor: ls[0].total_minor }]
              : []
            const c = buildCreditNoteDocument(
              inv,
              { number_text: "C", issued_at: "2026-01-02T00:00:00Z" },
              amount,
              remaining,
              returned
            )
            expect(c.gross_minor).toBe(-amount)
            expect(c.net_minor + c.vat_minor).toBe(c.gross_minor)
            credits.push(c)
            credited += amount
            for (const g of remainingGroups(inv, credits)) {
              expect(g.gross_minor).toBeGreaterThanOrEqual(0)
              expect(g.vat_minor).toBeGreaterThanOrEqual(0)
              expect(g.net_minor).toBeGreaterThanOrEqual(0)
              expect(g.net_minor + g.vat_minor).toBe(g.gross_minor)
            }
          }
          for (const p of pcts) {
            const left = inv.gross_minor - credited
            const amount = Math.floor((left * p) / 100)
            if (amount > 0) step(amount)
          }
          const left = inv.gross_minor - credited
          if (left > 0) step(left)
          const sum = credits.reduce(
            (t, c) => ({
              net: t.net + c.net_minor,
              vat: t.vat + c.vat_minor,
              gross: t.gross + c.gross_minor,
            }),
            { net: 0, vat: 0, gross: 0 }
          )
          expect(sum.gross).toBe(0 - inv.gross_minor)
          expect(sum.net).toBe(0 - inv.net_minor)
          expect(sum.vat).toBe(0 - inv.vat_minor)
          // one cent more is refused
          expect(() =>
            buildCreditNoteDocument(
              inv,
              { number_text: "C", issued_at: "2026-01-02T00:00:00Z" },
              1,
              remainingGroups(inv, credits)
            )
          ).toThrow()
        }
      ),
      RUNS
    )
  })
})
