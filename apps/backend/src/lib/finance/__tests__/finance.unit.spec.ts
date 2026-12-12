import fc from "fast-check"
import {
  CSV_COLUMNS,
  FinanceError,
  checkCorrection,
  checkEntryInput,
  checkProgression,
  countedAs,
  csvInteger,
  csvText,
  currencyExponent,
  discrepancyDedupeKey,
  discrepancySeverity,
  entriesCsv,
  factsFromOrder,
  majorToMinor,
  netOf,
  optionalId,
  orderTotals,
  reconcileOrder,
  requireKey,
  sameEntry,
  toDate,
  type EntryInput,
  type LedgerEntry,
  type MedusaPaymentFacts,
  ENTRY_SOURCES,
} from ".."

let seq = 0
const T = new Date("2026-12-01T10:00:00.000Z")
const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: `fent_${++seq}`,
  store_id: "sc_a",
  order_id: "order_1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "supplier_cost",
  amount_minor: -1000,
  currency: "eur",
  status: "confirmed",
  source: "simulation",
  source_ref: `ref_${seq}`,
  idempotency_key: `key_${seq}`,
  corrects_entry_id: null,
  occurred_at: T,
  recorded_at: T,
  recorded_by: "user_1",
  ...over,
})
const input = (over: Partial<EntryInput> = {}): EntryInput => ({
  store_id: "sc_a",
  order_id: "order_1",
  kind: "supplier_cost",
  amount_minor: -1000,
  currency: "eur",
  status: "estimated",
  source: "simulation",
  source_ref: "so_1",
  idempotency_key: "k1",
  occurred_at: T.toISOString(),
  recorded_by: "user_1",
  ...over,
})
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as FinanceError).code
  }
  return "no_error"
}

describe("entry input", () => {
  it("accepts stripe_test as an entry source", () => {
    expect(ENTRY_SOURCES).toContain("stripe_test")
    expect(checkEntryInput(input({ source: "stripe_test" })).source).toBe(
      "stripe_test"
    )
  })
  it("normalises a valid entry", () => {
    const c = checkEntryInput(input())
    expect(c).toMatchObject({
      kind: "supplier_cost",
      amount_minor: -1000,
      corrects_entry_id: null,
      supplier_order_id: null,
    })
    expect(c.occurred_at).toEqual(T)
  })
  it.each([
    [{ kind: "correction" as never }, "invalid_request"],
    [{ kind: "nope" as never }, "invalid_request"],
    [{ amount_minor: 1.5 }, "invalid_money"],
    [{ amount_minor: "5" as never }, "invalid_money"],
    [{ amount_minor: Number.MAX_SAFE_INTEGER + 1 }, "invalid_money"],
    [{ amount_minor: 10 }, "invalid_direction"],
    [
      { kind: "customer_capture_ref" as const, amount_minor: -1 },
      "invalid_direction",
    ],
    [{ kind: "adjustment" as const, amount_minor: 0 }, "invalid_direction"],
    [{ currency: "EUR" }, "invalid_currency"],
    [{ status: "final" as never }, "invalid_request"],
    [{ source: "bank" as never }, "invalid_request"],
    [{ source_ref: "" }, "invalid_request"],
    [{ idempotency_key: "has space" }, "invalid_request"],
    [{ occurred_at: "not a date" }, "invalid_request"],
    [{ occurred_at: undefined as never }, "invalid_request"],
    [{ store_id: "" }, "invalid_request"],
    [{ order_id: "bad id!" }, "invalid_request"],
  ])("refuses %p", (over, expected) => {
    expect(code(() => checkEntryInput(input(over)))).toBe(expected)
  })
  it("refuses a missing input", () => {
    expect(code(() => checkEntryInput(null as never))).toBe("invalid_request")
  })
  it("allows zero for signed kinds and either sign for adjustments", () => {
    expect(checkEntryInput(input({ amount_minor: 0 })).amount_minor).toBe(0)
    expect(
      checkEntryInput(input({ kind: "adjustment", amount_minor: 5 }))
        .amount_minor
    ).toBe(5)
    expect(
      checkEntryInput(input({ kind: "adjustment", amount_minor: -5 }))
        .amount_minor
    ).toBe(-5)
  })
  it("helpers", () => {
    expect(optionalId(undefined, "x")).toBeNull()
    expect(optionalId(null, "x")).toBeNull()
    expect(requireKey("a/b:c", "k")).toBe("a/b:c")
    expect(toDate(T, "d")).toBe(T)
  })
})

describe("corrections", () => {
  const target = entry({
    id: "fent_t",
    amount_minor: -1000,
    status: "estimated",
  })
  const corr = (over: Record<string, unknown> = {}) => ({
    store_id: "sc_a",
    corrects_entry_id: "fent_t",
    amount_minor: 200,
    currency: "eur",
    source: "admin" as const,
    source_ref: "fix",
    idempotency_key: "c1",
    occurred_at: T,
    recorded_by: "user_1",
    ...over,
  })
  it("inherits scope and status of the target", () => {
    const c = checkCorrection(target, [], corr())
    expect(c).toMatchObject({
      kind: "correction",
      status: "estimated",
      order_id: "order_1",
      corrects_entry_id: "fent_t",
      amount_minor: 200,
    })
  })
  it("never revives a superseded entry", () => {
    const zeroed = entry({
      kind: "correction",
      corrects_entry_id: "fent_t",
      amount_minor: 1000,
    })
    expect(
      code(() =>
        checkCorrection(target, [zeroed], corr({ amount_minor: -100 }))
      )
    ).toBe("entry_superseded")
  })
  it("may bring the net to zero but not reverse it", () => {
    expect(
      checkCorrection(target, [], corr({ amount_minor: 1000 })).amount_minor
    ).toBe(1000)
    expect(
      code(() => checkCorrection(target, [], corr({ amount_minor: 1001 })))
    ).toBe("correction_flips_sign")
    const prior = entry({
      kind: "correction",
      corrects_entry_id: "fent_t",
      amount_minor: 900,
    })
    expect(
      code(() => checkCorrection(target, [prior], corr({ amount_minor: 200 })))
    ).toBe("correction_flips_sign")
    expect(
      checkCorrection(target, [prior], corr({ amount_minor: -500 }))
        .amount_minor
    ).toBe(-500)
  })
  it.each([
    [{ store_id: "sc_b" }, "entry_not_found"],
    [{ corrects_entry_id: "fent_other" }, "entry_not_found"],
    [{ corrects_entry_id: undefined }, "invalid_request"],
    [{ currency: "usd" }, "currency_mismatch"],
    [{ amount_minor: 0 }, "invalid_money"],
  ])("refuses %p", (over, expected) => {
    expect(code(() => checkCorrection(target, [], corr(over) as never))).toBe(
      expected
    )
  })
  it("refuses correcting a correction or a zero entry, and a missing input", () => {
    expect(
      code(() => checkCorrection({ ...target, kind: "correction" }, [], corr()))
    ).toBe("correction_of_correction")
    expect(
      code(() => checkCorrection({ ...target, amount_minor: 0 }, [], corr()))
    ).toBe("correction_flips_sign")
    expect(code(() => checkCorrection(target, [], null as never))).toBe(
      "invalid_request"
    )
  })
  it("netOf adds only corrections of that entry", () => {
    const others = [
      entry({
        kind: "correction",
        corrects_entry_id: "fent_t",
        amount_minor: 300,
      }),
      entry({
        kind: "correction",
        corrects_entry_id: "fent_x",
        amount_minor: 5,
      }),
      entry({
        kind: "supplier_cost",
        corrects_entry_id: "fent_t",
        amount_minor: -7,
      }),
    ]
    expect(netOf(target, others)).toBe(-700)
  })
  it("property: any sequence of accepted corrections keeps the net direction", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.array(fc.integer({ min: -2_000_000, max: 2_000_000 }), {
          maxLength: 15,
        }),
        (mag, deltas) => {
          const t = entry({ id: "fent_p", amount_minor: -mag })
          const stored: LedgerEntry[] = []
          for (const delta of deltas) {
            try {
              const c = checkCorrection(
                t,
                stored,
                corr({ corrects_entry_id: "fent_p", amount_minor: delta })
              )
              stored.push(entry({ ...c, id: `fent_c${stored.length}` }))
            } catch {
              /* refused */
            }
            const net = netOf(t, stored)
            if (net > 0) return false
          }
          return true
        }
      )
    )
  })
})

describe("status progression", () => {
  const est = entry({ id: "fent_e", status: "estimated", amount_minor: -1000 })
  const prog = (over: Record<string, unknown> = {}) => ({
    store_id: "sc_a",
    entry_id: "fent_e",
    status: "confirmed" as const,
    amount_minor: -1100,
    source: "supplier" as const,
    source_ref: "inv_1",
    idempotency_key: "p1",
    occurred_at: T,
    recorded_by: "system_x",
    ...over,
  })
  it("writes a new entry and a correction that zeroes the old one", () => {
    const { entry: e, correction } = checkProgression(est, [], prog())
    expect(e).toMatchObject({
      kind: "supplier_cost",
      status: "confirmed",
      amount_minor: -1100,
      corrects_entry_id: null,
    })
    expect(correction).toMatchObject({
      kind: "correction",
      status: "estimated",
      amount_minor: 1000,
      corrects_entry_id: "fent_e",
      idempotency_key: "p1:supersede",
    })
  })
  it("accounts for earlier corrections", () => {
    const prior = entry({
      kind: "correction",
      corrects_entry_id: "fent_e",
      amount_minor: 400,
    })
    expect(checkProgression(est, [prior], prog()).correction.amount_minor).toBe(
      600
    )
  })
  it.each([
    [{ status: "estimated" }, "status_not_later"],
    [{ status: "bogus" }, "invalid_request"],
    [{ store_id: "sc_b" }, "entry_not_found"],
    [{ idempotency_key: "x".repeat(181) }, "invalid_request"],
    [{ amount_minor: 5 }, "invalid_direction"],
  ])("refuses %p", (over, expected) => {
    expect(code(() => checkProgression(est, [], prog(over) as never))).toBe(
      expected
    )
  })
  it("refuses a superseded entry, a correction and a missing input", () => {
    const zeroed = entry({
      kind: "correction",
      corrects_entry_id: "fent_e",
      amount_minor: 1000,
    })
    expect(code(() => checkProgression(est, [zeroed], prog()))).toBe(
      "already_superseded"
    )
    expect(
      code(() => checkProgression({ ...est, kind: "correction" }, [], prog()))
    ).toBe("correction_of_correction")
    expect(code(() => checkProgression(est, [], null as never))).toBe(
      "invalid_request"
    )
  })
  it("sameEntry compares every stored business field", () => {
    const w = checkEntryInput(input())
    const stored = entry({ ...w, id: "fent_s" })
    expect(sameEntry(stored, w)).toBe(true)
    for (const k of [
      "store_id",
      "order_id",
      "supplier_order_id",
      "refund_request_id",
      "kind",
      "amount_minor",
      "currency",
      "status",
      "source",
      "source_ref",
      "corrects_entry_id",
    ] as const) {
      expect(
        sameEntry(
          {
            ...stored,
            [k]: k === "amount_minor" ? -1 : "other",
          } as LedgerEntry,
          w
        )
      ).toBe(false)
    }
  })
})

describe("overflow safety (SEC-0915-07)", () => {
  const MAX = Number.MAX_SAFE_INTEGER
  it("totals never fail: out-of-range sums are null with overflow", () => {
    const [t] = orderTotals([
      entry({ kind: "adjustment", amount_minor: MAX }),
      entry({ kind: "adjustment", amount_minor: MAX }),
      entry({ kind: "supplier_cost", amount_minor: -5 }),
    ])
    expect(t.overflow).toBe(true)
    expect(t.confirmed.adjustment).toBeNull()
    expect(t.confirmed.net).toBeNull()
    expect(t.confirmed.supplier_cost).toBe(-5)
    expect(orderTotals([entry()])[0].overflow).toBe(false)
  })
  it("a net that leaves the range cancels back into it", () => {
    const [t] = orderTotals([
      entry({ kind: "adjustment", amount_minor: MAX }),
      entry({ kind: "adjustment", amount_minor: MAX }),
      entry({ kind: "adjustment", amount_minor: -MAX }),
    ])
    expect([t.overflow, t.confirmed.adjustment]).toEqual([false, MAX])
  })
  it("reconciliation never fails on huge references and flags them", () => {
    const facts = {
      order_id: "order_1",
      currency: "eur",
      captured_minor: 100,
      refunds: [],
    }
    const out = reconcileOrder({
      order_id: "order_1",
      entries: [
        entry({ kind: "customer_capture_ref", amount_minor: MAX }),
        entry({ kind: "customer_capture_ref", amount_minor: MAX }),
        entry({
          kind: "customer_refund_ref",
          amount_minor: -MAX,
          source_ref: "a",
        }),
        entry({
          kind: "customer_refund_ref",
          amount_minor: -MAX,
          source_ref: "a",
        }),
      ],
      facts,
      supplier_orders: null,
    })
    expect(
      out.map((d) => [d.code, d.actual_minor, d.details.overflow ?? null])
    ).toEqual([
      ["capture_ref_mismatch", null, "out_of_safe_range"],
      ["refunds_exceed_captures", null, "out_of_safe_range"],
      ["refund_ref_unmatched", null, "out_of_safe_range"],
    ])
  })
  it("a write whose net would leave the range is refused, not crashed", () => {
    const t = entry({ id: "fent_m", amount_minor: -MAX })
    expect(
      code(() =>
        checkCorrection(t, [], {
          store_id: "sc_a",
          corrects_entry_id: "fent_m",
          amount_minor: -1,
          currency: "eur",
          source: "admin",
          source_ref: "x",
          idempotency_key: "k",
          occurred_at: T,
          recorded_by: "user_1",
        })
      )
    ).toBe("amount_out_of_range")
    const prior = entry({
      kind: "correction",
      corrects_entry_id: "fent_m",
      amount_minor: -MAX,
    })
    expect(code(() => netOf(t, [prior]))).toBe("amount_out_of_range")
  })
})

describe("totals", () => {
  it("keeps statuses apart and nets corrections where the target counts", () => {
    const est = entry({
      id: "fent_e",
      status: "estimated",
      amount_minor: -1000,
    })
    const conf = entry({ status: "confirmed", amount_minor: -1100 })
    const zero = entry({
      kind: "correction",
      corrects_entry_id: "fent_e",
      amount_minor: 1000,
      status: "estimated",
    })
    const cap = entry({ kind: "customer_capture_ref", amount_minor: 5000 })
    const pend = entry({
      kind: "payment_fee",
      status: "pending",
      amount_minor: -150,
    })
    const usd = entry({ currency: "usd", amount_minor: -10 })
    const orphan = entry({
      kind: "correction",
      corrects_entry_id: "fent_missing",
      amount_minor: 3,
    })
    const other = entry({ order_id: null, amount_minor: -1 })
    const [none, eur, us] = orderTotals([
      est,
      conf,
      zero,
      cap,
      pend,
      usd,
      orphan,
      other,
    ])
    expect(none.order_id).toBeNull()
    expect(eur).toMatchObject({
      order_id: "order_1",
      currency: "eur",
      unresolved_corrections: 3,
    })
    expect(eur.estimated.supplier_cost).toBe(0)
    expect(eur.confirmed.supplier_cost).toBe(-1100)
    expect(eur.confirmed.customer_capture_ref).toBe(5000)
    expect(eur.confirmed.net).toBe(3900)
    expect(eur.pending.payment_fee).toBe(-150)
    expect(eur.pending.net).toBe(-150)
    expect(us.currency).toBe("usd")
    expect(us.confirmed.net).toBe(-10)
  })
  it("countedAs: a correction of a correction counts nowhere", () => {
    const a = entry({
      id: "fent_a",
      kind: "correction",
      corrects_entry_id: "fent_z",
    })
    const b = entry({ kind: "correction", corrects_entry_id: "fent_a" })
    expect(countedAs(b, new Map([[a.id, a]]))).toBeNull()
    expect(countedAs({ ...b, corrects_entry_id: null }, new Map())).toBeNull()
  })
  it("orders groups deterministically", () => {
    const rows = orderTotals([
      entry({ order_id: "b" }),
      entry({ order_id: "a", currency: "usd" }),
      entry({ order_id: "a" }),
      entry({ order_id: "a" }),
    ])
    expect(rows.map((r) => `${r.order_id}/${r.currency}`)).toEqual([
      "a/eur",
      "a/usd",
      "b/eur",
    ])
  })
  it("property: the sum over statuses equals the plain sum of all resolvable entries", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            amt: fc.integer({ min: 1, max: 1e9 }),
            status: fc.constantFrom(
              "estimated",
              "pending",
              "confirmed" as const
            ),
            corr: fc.integer({ min: 0, max: 1e9 }),
          }),
          { maxLength: 20 }
        ),
        (rows) => {
          const es: LedgerEntry[] = []
          for (const r of rows) {
            const e = entry({ amount_minor: -r.amt, status: r.status })
            es.push(e)
            if (r.corr)
              es.push(
                entry({
                  kind: "correction",
                  corrects_entry_id: e.id,
                  amount_minor: Math.min(r.corr, r.amt),
                })
              )
          }
          const t = orderTotals(es)
          const total = t.reduce(
            (s, x) => s + x.estimated.net! + x.pending.net! + x.confirmed.net!,
            0
          )
          return total === es.reduce((s, e) => s + e.amount_minor, 0)
        }
      )
    )
  })
})

// ----- reconciliation recon-v1 ----------------------------------------------

type World = {
  entries: LedgerEntry[]
  facts: MedusaPaymentFacts
  supplier_orders: { supplier_order_id: string; currency: string }[]
}

/** A consistent order: ledger references equal Medusa, every supplier order has a confirmed cost. */
const consistent = fc
  .record({
    captures: fc.array(fc.integer({ min: 1, max: 500_000 }), {
      minLength: 1,
      maxLength: 4,
    }),
    refundShares: fc.array(fc.integer({ min: 1, max: 100 }), { maxLength: 3 }),
    suppliers: fc.array(fc.integer({ min: 1, max: 100_000 }), { maxLength: 3 }),
    splitCapture: fc.boolean(),
  })
  .map(({ captures, refundShares, suppliers, splitCapture }): World => {
    const captured = captures.reduce((a, b) => a + b, 0)
    // Refunds sum to at most the captured total.
    const totalShare = refundShares.reduce((a, b) => a + b, 0) + 1
    const refunds = refundShares
      .map((s, i) => ({
        refund_id: `ref_${i}`,
        amount_minor: Math.floor((captured * s) / totalShare),
      }))
      .filter((r) => r.amount_minor > 0)
    const entries: LedgerEntry[] = []
    if (splitCapture)
      for (const c of captures)
        entries.push(entry({ kind: "customer_capture_ref", amount_minor: c }))
    else
      entries.push(
        entry({ kind: "customer_capture_ref", amount_minor: captured })
      )
    for (const r of refunds)
      entries.push(
        entry({
          kind: "customer_refund_ref",
          amount_minor: -r.amount_minor,
          source_ref: r.refund_id,
        })
      )
    const supplier_orders = suppliers.map((_, i) => ({
      supplier_order_id: `so_${i}`,
      currency: "eur",
    }))
    suppliers.forEach((c, i) =>
      entries.push(
        entry({
          kind: "supplier_cost",
          amount_minor: -c,
          supplier_order_id: `so_${i}`,
        })
      )
    )
    // Noise that must not matter: superseded estimates and unconfirmed refs.
    const est = entry({
      kind: "customer_capture_ref",
      status: "estimated",
      amount_minor: 77,
    })
    entries.push(est)
    const sup = entry({
      kind: "customer_refund_ref",
      amount_minor: -5,
      source_ref: "ref_ghost",
    })
    entries.push(
      sup,
      entry({ kind: "correction", corrects_entry_id: sup.id, amount_minor: 5 })
    )
    return {
      entries,
      facts: {
        order_id: "order_1",
        currency: "eur",
        captured_minor: captured,
        refunds,
      },
      supplier_orders,
    }
  })

const run = (w: World) =>
  reconcileOrder({
    order_id: "order_1",
    entries: w.entries,
    facts: w.facts,
    supplier_orders: w.supplier_orders,
  }).map((d) => d.code)

describe("recon-v1", () => {
  it("treats stripe_test entries exactly like simulation entries", () => {
    const world = (source: LedgerEntry["source"]) => {
      const capture = entry({
        kind: "customer_capture_ref",
        amount_minor: 5000,
        source,
        source_ref: "pay_1",
      })
      const refund = entry({
        kind: "customer_refund_ref",
        amount_minor: -500,
        source,
        source_ref: "ref_x",
      })
      return (captured: number) =>
        reconcileOrder({
          order_id: "order_1",
          entries: [capture, refund],
          facts: {
            order_id: "order_1",
            currency: "eur",
            captured_minor: captured,
            refunds: [{ refund_id: "ref_x", amount_minor: 500 }],
          },
          supplier_orders: null,
        }).map((d) => d.code)
    }
    for (const captured of [5000, 4000]) {
      expect(world("stripe_test")(captured)).toEqual(
        world("simulation")(captured)
      )
    }
    expect(world("stripe_test")(5000)).toEqual([])
    expect(world("stripe_test")(4000)).toContain("capture_ref_mismatch")
  })

  it("property: a consistent ledger yields no discrepancy", () => {
    fc.assert(fc.property(consistent, (w) => run(w).length === 0))
  })

  it("property: a changed capture reference yields exactly capture_ref_mismatch", () => {
    fc.assert(
      fc.property(
        consistent,
        fc.integer({ min: 1, max: 1000 }),
        fc.boolean(),
        (w, k, up) => {
          const i = w.entries.findIndex(
            (e) => e.kind === "customer_capture_ref" && e.status === "confirmed"
          )
          const e = w.entries[i]
          const amt = up ? e.amount_minor + k : e.amount_minor - k
          fc.pre(amt > 0)
          w.entries[i] = { ...e, amount_minor: amt }
          return (
            JSON.stringify(run(w)) === JSON.stringify(["capture_ref_mismatch"])
          )
        }
      )
    )
  })

  it("property: a missing refund reference yields exactly refund_ref_missing", () => {
    fc.assert(
      fc.property(consistent, (w) => {
        const i = w.entries.findIndex(
          (e) =>
            e.kind === "customer_refund_ref" &&
            e.source_ref.startsWith("ref_") &&
            e.source_ref !== "ref_ghost"
        )
        fc.pre(i >= 0)
        w.entries.splice(i, 1)
        return JSON.stringify(run(w)) === JSON.stringify(["refund_ref_missing"])
      })
    )
  })

  it("property: a smaller refund reference yields exactly refund_ref_mismatch", () => {
    fc.assert(
      fc.property(consistent, fc.integer({ min: 1, max: 1e6 }), (w, k) => {
        const i = w.entries.findIndex(
          (e) =>
            e.kind === "customer_refund_ref" && e.source_ref !== "ref_ghost"
        )
        fc.pre(i >= 0 && -w.entries[i].amount_minor >= 2)
        const mag = -w.entries[i].amount_minor
        w.entries[i] = { ...w.entries[i], amount_minor: -(1 + (k % (mag - 1))) }
        return (
          JSON.stringify(run(w)) === JSON.stringify(["refund_ref_mismatch"])
        )
      })
    )
  })

  it("property: an unknown refund reference within the captured total yields exactly refund_ref_unmatched", () => {
    fc.assert(
      fc.property(consistent, fc.integer({ min: 1, max: 1e6 }), (w, k) => {
        const refunded = w.facts.refunds.reduce((a, r) => a + r.amount_minor, 0)
        const room = w.facts.captured_minor - refunded
        fc.pre(room >= 1)
        w.entries.push(
          entry({
            kind: "customer_refund_ref",
            amount_minor: -(1 + (k % room)),
            source_ref: "re_unknown",
          })
        )
        return (
          JSON.stringify(run(w)) === JSON.stringify(["refund_ref_unmatched"])
        )
      })
    )
  })

  it("property: a reference in another currency yields exactly customer_currency_mismatch", () => {
    fc.assert(
      fc.property(
        consistent,
        fc.integer({ min: 1, max: 1e6 }),
        fc.boolean(),
        (w, k, refund) => {
          w.entries.push(
            refund
              ? entry({
                  kind: "customer_refund_ref",
                  amount_minor: -k,
                  currency: "usd",
                  source_ref: "ref_0",
                })
              : entry({
                  kind: "customer_capture_ref",
                  amount_minor: k,
                  currency: "usd",
                })
          )
          return (
            JSON.stringify(run(w)) ===
            JSON.stringify(["customer_currency_mismatch"])
          )
        }
      )
    )
  })

  it("property: a missing supplier cost yields exactly supplier_cost_missing", () => {
    fc.assert(
      fc.property(consistent, (w) => {
        const i = w.entries.findIndex((e) => e.kind === "supplier_cost")
        fc.pre(i >= 0)
        w.entries.splice(i, 1)
        return (
          JSON.stringify(run(w)) === JSON.stringify(["supplier_cost_missing"])
        )
      })
    )
  })

  it("property: a supplier cost in another currency yields exactly supplier_cost_currency_mismatch", () => {
    fc.assert(
      fc.property(consistent, (w) => {
        const i = w.entries.findIndex((e) => e.kind === "supplier_cost")
        fc.pre(i >= 0)
        w.entries[i] = { ...w.entries[i], currency: "gbp" }
        return (
          JSON.stringify(run(w)) ===
          JSON.stringify(["supplier_cost_currency_mismatch"])
        )
      })
    )
  })

  it("property: missing Medusa facts with references yield exactly medusa_facts_missing", () => {
    fc.assert(
      fc.property(consistent, (w) => {
        const codes = reconcileOrder({
          order_id: "order_1",
          entries: w.entries,
          facts: null,
          supplier_orders: w.supplier_orders,
        }).map((d) => d.code)
        return (
          JSON.stringify(codes) === JSON.stringify(["medusa_facts_missing"])
        )
      })
    )
  })

  it("property: Medusa refunds above captures are always flagged", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e9 }),
        fc.array(fc.integer({ min: 1, max: 1e9 }), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.boolean(),
        (captured, refunds, withRefs) => {
          fc.pre(refunds.reduce((a, b) => a + b, 0) > captured)
          const facts = {
            order_id: "order_1",
            currency: "eur",
            captured_minor: captured,
            refunds: refunds.map((a, i) => ({
              refund_id: `r${i}`,
              amount_minor: a,
            })),
          }
          const entries = withRefs
            ? refunds.map((a, i) =>
                entry({
                  kind: "customer_refund_ref",
                  amount_minor: -a,
                  source_ref: `r${i}`,
                })
              )
            : []
          return reconcileOrder({
            order_id: "order_1",
            entries,
            facts,
            supplier_orders: null,
          }).some((d) => d.code === "refunds_exceed_captures")
        }
      )
    )
  })

  it("property: ledger refund references above the captured total are always flagged", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e9 }),
        fc.array(fc.integer({ min: 1, max: 1e9 }), {
          minLength: 1,
          maxLength: 5,
        }),
        (captured, refs) => {
          fc.pre(refs.reduce((a, b) => a + b, 0) > captured)
          const entries = refs.map((a, i) =>
            entry({
              kind: "customer_refund_ref",
              amount_minor: -a,
              source_ref: `x${i}`,
            })
          )
          const facts = {
            order_id: "order_1",
            currency: "eur",
            captured_minor: captured,
            refunds: [],
          }
          return reconcileOrder({
            order_id: "order_1",
            entries,
            facts,
            supplier_orders: null,
          }).some((d) => d.code === "refunds_exceed_captures")
        }
      )
    )
  })

  it("reports unreadable Medusa payments even without references, and nothing for an order without either", () => {
    expect(
      reconcileOrder({
        order_id: "o",
        entries: [],
        facts: null,
        facts_reason: "mixed_currency",
        supplier_orders: null,
      })
    ).toEqual([
      expect.objectContaining({
        code: "medusa_facts_missing",
        details: { references: 0, reason: "mixed_currency" },
      }),
    ])
    expect(
      reconcileOrder({
        order_id: "o",
        entries: [],
        facts: null,
        supplier_orders: null,
      })
    ).toEqual([])
  })

  it("gives expected (Medusa) and actual (ledger) values, a stable key and a severity", () => {
    const facts = {
      order_id: "order_1",
      currency: "eur",
      captured_minor: 1000,
      refunds: [],
    }
    const [d] = reconcileOrder({
      order_id: "order_1",
      entries: [entry({ kind: "customer_capture_ref", amount_minor: 900 })],
      facts,
      supplier_orders: null,
    })
    expect(d).toMatchObject({
      code: "capture_ref_mismatch",
      expected_minor: 1000,
      actual_minor: 900,
      currency: "eur",
      ref: "capture",
    })
    expect(discrepancyDedupeKey("sc_a", d)).toBe(
      "recon-v1:sc_a:order_1:capture_ref_mismatch:capture"
    )
    expect(discrepancyDedupeKey("sc_a", { ...d, order_id: null })).toBe(
      "recon-v1:sc_a:-:capture_ref_mismatch:capture"
    )
    expect(discrepancySeverity("refunds_exceed_captures")).toBe("critical")
    // Too long or unsafe for the port: a stable sha256 key within the limit.
    const long = { ...d, ref: "r".repeat(400) }
    const k = discrepancyDedupeKey("sc_a", long)
    expect(k).toMatch(/^recon-v1:sha256:[0-9a-f]{64}$/)
    expect(discrepancyDedupeKey("sc_a", long)).toBe(k)
    expect(
      discrepancyDedupeKey("sc_a", { ...d, ref: "r".repeat(401) })
    ).not.toBe(k)
    expect(discrepancyDedupeKey("sc_a", { ...d, ref: "has space" })).toMatch(
      /^recon-v1:sha256:/
    )
    expect(
      discrepancyDedupeKey("s".repeat(128), {
        ...d,
        order_id: "o".repeat(128),
        ref: "x".repeat(40),
      }).length
    ).toBeLessThanOrEqual(300)
  })

  it("groups unmatched references by source and sorts them", () => {
    const facts = {
      order_id: "order_1",
      currency: "eur",
      captured_minor: 100,
      refunds: [],
    }
    const entries = [
      entry({ kind: "customer_capture_ref", amount_minor: 100 }),
      entry({
        kind: "customer_refund_ref",
        amount_minor: -10,
        source_ref: "zz",
      }),
      entry({
        kind: "customer_refund_ref",
        amount_minor: -5,
        source_ref: "aa",
      }),
      entry({
        kind: "customer_refund_ref",
        amount_minor: -6,
        source_ref: "zz",
      }),
    ]
    const out = reconcileOrder({
      order_id: "order_1",
      entries,
      facts,
      supplier_orders: null,
    })
    expect(out.map((d) => [d.ref, d.actual_minor])).toEqual([
      ["aa", 5],
      ["zz", 16],
    ])
  })
})

// ----- CSV -------------------------------------------------------------------

describe("csv", () => {
  it("quotes per RFC 4180 and neutralises formulas", () => {
    expect(csvText("plain")).toBe("plain")
    expect(csvText(null)).toBe("")
    expect(csvText('a"b')).toBe('"a""b"')
    expect(csvText("a,b")).toBe('"a,b"')
    expect(csvText("a\nb")).toBe('"a\nb"')
    for (const s of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])
      expect(csvText(s).replace(/^"/, "").startsWith("'")).toBe(true)
    expect(csvText('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
  })
  it("writes integers as numbers and refuses others", () => {
    expect(csvInteger(-500)).toBe("-500")
    expect(() => csvInteger(1.5)).toThrow()
  })
  it("writes a header and one CRLF row per entry", () => {
    const e = entry({
      id: "fent_x",
      source_ref: "=cmd|' /C calc'!A0",
      amount_minor: -250,
    })
    const out = entriesCsv([e])
    const lines = out.split("\r\n")
    expect(lines[0]).toBe(CSV_COLUMNS.join(","))
    expect(lines).toHaveLength(3)
    expect(lines[2]).toBe("")
    expect(lines[1]).toContain(",-250,")
    expect(lines[1]).toContain("'=cmd|' /C calc'!A0")
    expect(lines[1]).toContain(T.toISOString())
  })
  it("property: every row has exactly one field per column after parsing", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const row = entriesCsv([entry({ source_ref: a, recorded_by: b })])
          .split("\r\n")
          .slice(1, -1)
          .join("\r\n")
        // Minimal RFC 4180 parser.
        const fields: string[] = []
        let cur = ""
        let q = false
        for (let i = 0; i < row.length; i++) {
          const ch = row[i]
          if (q) {
            if (ch === '"' && row[i + 1] === '"') {
              cur += '"'
              i++
            } else if (ch === '"') q = false
            else cur += ch
          } else if (ch === '"') q = true
          else if (ch === ",") {
            fields.push(cur)
            cur = ""
          } else cur += ch
        }
        fields.push(cur)
        return (
          fields.length === CSV_COLUMNS.length &&
          !/^[=+\-@\t\r]/.test(fields[10]) &&
          !/^[=+\-@\t\r]/.test(fields[15])
        )
      })
    )
  })
})

// ----- Medusa facts ----------------------------------------------------------

describe("medusa facts", () => {
  it("converts major units exactly per currency exponent", () => {
    expect(currencyExponent("eur")).toBe(2)
    expect(currencyExponent("jpy")).toBe(0)
    expect(currencyExponent("kwd")).toBe(3)
    expect(majorToMinor(19.99, "eur")).toBe(1999)
    expect(majorToMinor("19.9", "eur")).toBe(1990)
    expect(majorToMinor("19.990", "eur")).toBe(1999)
    expect(majorToMinor({ value: "5" }, "eur")).toBe(500)
    expect(majorToMinor({ numeric: 5 }, "eur")).toBe(500)
    expect(majorToMinor("1500", "jpy")).toBe(1500)
    expect(majorToMinor("1.234", "kwd")).toBe(1234)
    expect(majorToMinor("19.999", "eur")).toBeNull()
    expect(majorToMinor("1.5", "jpy")).toBeNull()
    expect(majorToMinor("-1", "eur")).toBeNull()
    expect(majorToMinor({}, "eur")).toBeNull()
    expect(majorToMinor(Infinity, "eur")).toBeNull()
    expect(majorToMinor(null, "eur")).toBeNull()
    expect(majorToMinor("", "eur")).toBeNull()
    expect(majorToMinor("999999999999999", "kwd")).toBeNull()
  })
  const order = (payments: any[]) => ({
    id: "order_1",
    currency_code: "eur",
    payment_collections: [{ payments }],
  })
  it("sums captures and lists refunds", () => {
    const r = factsFromOrder(
      order([
        {
          currency_code: "eur",
          captures: [{ amount: 10 }, { amount: "5.5" }],
          refunds: [
            { id: "ref_b", amount: 2 },
            { id: "ref_a", amount: 1 },
          ],
        },
        { captures: null, refunds: null },
      ])
    )
    expect(r).toEqual({
      reason: null,
      facts: {
        order_id: "order_1",
        currency: "eur",
        captured_minor: 1550,
        refunds: [
          { refund_id: "ref_a", amount_minor: 100 },
          { refund_id: "ref_b", amount_minor: 200 },
        ],
      },
    })
  })
  it("refuses what it cannot read exactly", () => {
    expect(factsFromOrder({ id: "o" }).reason).toBe("no_payments")
    expect(
      factsFromOrder({
        id: "o",
        payment_collections: [null, { payments: null }],
      }).reason
    ).toBe("no_payments")
    expect(
      factsFromOrder(
        order([{ currency_code: "eur" }, { currency_code: "usd" }])
      ).reason
    ).toBe("mixed_currency")
    expect(
      factsFromOrder({ id: "o", payment_collections: [{ payments: [{}] }] })
        .reason
    ).toBe("mixed_currency")
    expect(
      factsFromOrder(order([{ captures: [{ amount: "1.001" }] }])).reason
    ).toBe("unconvertible_amount")
    expect(factsFromOrder(order([{ refunds: [{ amount: 1 }] }])).reason).toBe(
      "unconvertible_amount"
    )
    expect(
      factsFromOrder(order([{ refunds: [{ id: "r", amount: "x" }] }])).reason
    ).toBe("unconvertible_amount")
    expect(
      factsFromOrder(
        order([
          {
            captures: [
              { amount: "90000000000000" },
              { amount: "90000000000000" },
            ],
          },
        ])
      ).reason
    ).toBe("unconvertible_amount")
  })
})
