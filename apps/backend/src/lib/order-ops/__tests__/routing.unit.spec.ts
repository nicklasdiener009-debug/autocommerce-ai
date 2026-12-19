import fc from "fast-check"
import {
  ROUTING_BLOCK_CODES,
  routeOrder,
  routingInputSchema,
  type RoutingBlockCode,
  type RoutingInput,
  type RoutingOffer,
} from ".."

const NOW = "2026-12-11T12:00:00.000Z"
const iso = (ageS: number) =>
  new Date(Date.parse(NOW) - ageS * 1000).toISOString()

const offer = (o: Partial<RoutingOffer> = {}): RoutingOffer => ({
  variant_id: "v1",
  supplier_id: "s1",
  supplier_variant_ref: "ref1",
  supplier_active: true,
  link_quarantined: false,
  sellable: "in_stock",
  stock_observed_at: iso(60),
  cost_minor: 1000,
  cost_currency: "eur",
  approved_cost_minor: 1000,
  cost_alert_threshold_bp: 500,
  ships_to: ["DE"],
  reliability_bp: 9000,
  preferred: false,
  ...o,
})

const input = (
  offers: RoutingOffer[],
  o: Partial<RoutingInput> = {}
): RoutingInput => ({
  order_id: "o1",
  store_id: "st1",
  destination_country: "DE",
  currency: "eur",
  lines: [{ order_line_id: "l1", variant_id: "v1", quantity: 2 }],
  offers,
  rules: { max_stock_age_s: 3600, allow_split: true },
  now: NOW,
  ...o,
})

const blockedCode = (offers: RoutingOffer[], o: Partial<RoutingInput> = {}) => {
  const r = routeOrder(input(offers, o))
  if (r.status !== "blocked") throw new Error("expected blocked")
  return r.reasons[0].code
}
const supplierOf = (r: ReturnType<typeof routeOrder>) => {
  if (r.status !== "routed") throw new Error("expected routed")
  return r.groups.map((g) => g.supplier_id)
}

describe("block codes", () => {
  const cases: [RoutingBlockCode, Partial<RoutingOffer>][] = [
    ["supplier_inactive", { supplier_active: false }],
    ["quarantined", { link_quarantined: true }],
    ["out_of_stock", { sellable: "out_of_stock" }],
    ["stock_unknown", { sellable: "unknown" }],
    ["stock_unknown", { stock_observed_at: null }],
    ["stock_unknown", { stock_observed_at: iso(-1) }],
    ["stock_stale", { stock_observed_at: iso(3601) }],
    ["cost_unknown", { cost_minor: null }],
    ["cost_unknown", { cost_currency: null }],
    ["cost_currency_mismatch", { cost_currency: "usd" }],
    ["approved_cost_unknown", { approved_cost_minor: null }],
    ["approved_cost_unknown", { approved_cost_minor: 0 }],
    ["cost_above_threshold", { cost_minor: 1051 }],
    ["destination_unknown", { ships_to: null }],
    ["destination_unsupported", { ships_to: ["FR"] }],
  ]
  it.each(cases)("%s", (code, patch) => {
    expect(blockedCode([offer(patch)])).toBe(code)
  })

  it("no_offer when there is no offer for the variant", () => {
    expect(blockedCode([])).toBe("no_offer")
    expect(blockedCode([offer({ variant_id: "other" })])).toBe("no_offer")
  })

  it("offer unparseable stock date is invalid input (schema), a null one is stock_unknown", () => {
    expect(() =>
      routeOrder(input([offer({ stock_observed_at: "garbage" })]))
    ).toThrow(/invalid_routing_input/)
  })

  it("lists every code once", () => {
    expect(new Set(ROUTING_BLOCK_CODES).size).toBe(ROUTING_BLOCK_CODES.length)
    expect(ROUTING_BLOCK_CODES).toContain("split_not_allowed")
  })
})

describe("eligibility details", () => {
  it("fixed check order: the first failing check wins", () => {
    expect(
      blockedCode([
        offer({
          supplier_active: false,
          link_quarantined: true,
          sellable: "unknown",
        }),
      ])
    ).toBe("supplier_inactive")
    expect(
      blockedCode([
        offer({ sellable: "out_of_stock", stock_observed_at: null }),
      ])
    ).toBe("out_of_stock")
    expect(
      blockedCode([
        offer({
          cost_minor: null,
          cost_currency: "usd",
          approved_cost_minor: null,
        }),
      ])
    ).toBe("cost_unknown")
    expect(
      blockedCode([offer({ cost_currency: "usd", approved_cost_minor: null })])
    ).toBe("cost_currency_mismatch")
    expect(
      blockedCode([offer({ approved_cost_minor: null, ships_to: null })])
    ).toBe("approved_cost_unknown")
    expect(blockedCode([offer({ cost_minor: 2000, ships_to: null })])).toBe(
      "cost_above_threshold"
    )
  })

  it("stock age equal to the maximum is fine, one second more is stale", () => {
    expect(
      routeOrder(input([offer({ stock_observed_at: iso(3600) })])).status
    ).toBe("routed")
    expect(blockedCode([offer({ stock_observed_at: iso(3601) })])).toBe(
      "stock_stale"
    )
    expect(routeOrder(input([offer({ stock_observed_at: NOW })])).status).toBe(
      "routed"
    )
  })

  it("threshold boundary is exact on the truncated basis points", () => {
    // approved 1000, threshold 500 bp: 1050 is exactly 500 bp, 1051 is 510 bp
    expect(routeOrder(input([offer({ cost_minor: 1050 })])).status).toBe(
      "routed"
    )
    expect(blockedCode([offer({ cost_minor: 1051 })])).toBe(
      "cost_above_threshold"
    )
    // approved 3: cost 4 is 3333 bp truncated; threshold 3333 passes, 3332 blocks
    const o = (t: number) =>
      offer({
        approved_cost_minor: 3,
        cost_minor: 4,
        cost_alert_threshold_bp: t,
      })
    expect(routeOrder(input([o(3333)])).status).toBe("routed")
    expect(blockedCode([o(3332)])).toBe("cost_above_threshold")
  })

  it("a cost decrease never blocks, even with threshold 0", () => {
    const r = routeOrder(
      input([offer({ cost_minor: 1, cost_alert_threshold_bp: 0 })])
    )
    expect(r.status).toBe("routed")
    expect(
      routeOrder(input([offer({ cost_minor: 0, cost_alert_threshold_bp: 0 })]))
        .status
    ).toBe("routed")
  })

  it("compares currency and country case-insensitively on the offer side", () => {
    const r = routeOrder(
      input([offer({ cost_currency: "EUR", ships_to: ["de"] })])
    )
    expect(r.status).toBe("routed")
  })

  it("ignores offers for other variants", () => {
    const r = routeOrder(
      input([
        offer({ variant_id: "v2", supplier_id: "cheap", cost_minor: 1 }),
        offer({ supplier_id: "s9" }),
      ])
    )
    expect(supplierOf(r)).toEqual(["s9"])
  })
})

describe("large supplier costs", () => {
  // One basis point is 10 billion minor units. Multiplying the increase
  // by 10,000 exceeds safe integer range even though the order total fits.
  const approved = 100_000_000_000_000
  const atLimit = 105_000_000_000_000
  const nextBp = 105_010_000_000_000
  const large = (cost_minor: number) =>
    offer({
      approved_cost_minor: approved,
      cost_minor,
      cost_alert_threshold_bp: 500,
    })

  it.each([atLimit, nextBp - 1])(
    "routes cost %i at 500 bp after truncation and keeps the exact line total",
    (cost) => {
      expect(routeOrder(input([large(cost)]))).toMatchObject({
        status: "routed",
        groups: [{ lines: [{ expected_cost_minor: 2 * cost }] }],
      })
    }
  )

  it("blocks at 501 bp when even the cheapest offer exceeds the limit", () => {
    expect(
      routeOrder(
        input([large(nextBp), { ...large(nextBp + 1), supplier_id: "s2" }])
      )
    ).toEqual({
      status: "blocked",
      reasons: [{ order_line_id: "l1", code: "cost_above_threshold" }],
    })
  })

  const lines = [
    { order_line_id: "l1", variant_id: "v1", quantity: 1 },
    { order_line_id: "l2", variant_id: "v2", quantity: 1 },
  ]

  it.each([true, false])(
    "falls back when the preferred supplier exceeds the limit (allow_split=%s)",
    (allow_split) => {
      const offers = [
        offer({
          preferred: true,
          cost_minor: Number.MAX_SAFE_INTEGER,
          approved_cost_minor: 1,
        }),
        offer({ supplier_id: "s2" }),
        offer({ variant_id: "v2", cost_minor: 900 }),
        offer({ variant_id: "v2", supplier_id: "s2" }),
      ]
      const result = routeOrder(
        input(offers, { lines, rules: { max_stock_age_s: 3600, allow_split } })
      )
      expect(result).toMatchObject({
        status: "routed",
        groups: allow_split
          ? [
              { supplier_id: "s1", lines: [{ order_line_id: "l2" }] },
              { supplier_id: "s2", lines: [{ order_line_id: "l1" }] },
            ]
          : [
              {
                supplier_id: "s2",
                lines: [{ order_line_id: "l1" }, { order_line_id: "l2" }],
              },
            ],
      })
    }
  )

  it("rejects an unsafe single-supplier total even when both line costs fit", () => {
    const max = Number.MAX_SAFE_INTEGER
    const offers = [
      offer({ cost_minor: max, approved_cost_minor: max }),
      offer({ variant_id: "v2", cost_minor: 1 }),
    ]
    expect(() =>
      routeOrder(
        input(offers, {
          lines,
          rules: { max_stock_age_s: 3600, allow_split: false },
        })
      )
    ).toThrow(/invalid_money: amount_minor/)
  })
})

describe("block reason selection", () => {
  it("uses the offer that passed the most checks", () => {
    const code = blockedCode([
      offer({ supplier_id: "a", supplier_active: false }),
      offer({ supplier_id: "b", ships_to: ["FR"] }),
      offer({ supplier_id: "c", sellable: "out_of_stock" }),
    ])
    expect(code).toBe("destination_unsupported")
  })

  it("ties go to the smallest supplier_id, then supplier_variant_ref", () => {
    expect(
      blockedCode([
        offer({ supplier_id: "b", sellable: "out_of_stock" }),
        offer({ supplier_id: "a", sellable: "unknown" }),
      ])
    ).toBe("stock_unknown")
    expect(
      blockedCode([
        offer({
          supplier_id: "a",
          supplier_variant_ref: "z",
          link_quarantined: true,
        }),
        offer({
          supplier_id: "a",
          supplier_variant_ref: "y",
          supplier_active: false,
        }),
        offer({
          supplier_id: "a",
          supplier_variant_ref: "x",
          link_quarantined: true,
        }),
      ])
    ).toBe("quarantined")
    expect(
      blockedCode([
        offer({
          supplier_id: "a",
          supplier_variant_ref: "y",
          sellable: "unknown",
        }),
        offer({
          supplier_id: "a",
          supplier_variant_ref: "x",
          sellable: "out_of_stock",
        }),
      ])
    ).toBe("out_of_stock")
    expect(
      blockedCode([
        offer({
          supplier_id: "a",
          supplier_variant_ref: "x",
          sellable: "out_of_stock",
        }),
        offer({
          supplier_id: "a",
          supplier_variant_ref: "y",
          sellable: "unknown",
        }),
      ])
    ).toBe("out_of_stock")
  })

  it("reports only the failing lines and keeps the others out", () => {
    const r = routeOrder(
      input([offer()], {
        lines: [
          { order_line_id: "l1", variant_id: "v1", quantity: 1 },
          { order_line_id: "l2", variant_id: "v2", quantity: 1 },
        ],
      })
    )
    expect(r).toEqual({
      status: "blocked",
      reasons: [{ order_line_id: "l2", code: "no_offer" }],
    })
  })
})

describe("choice with allow_split true", () => {
  it("prefers the preferred offer over a cheaper one", () => {
    const r = routeOrder(
      input([
        offer({ supplier_id: "a", cost_minor: 900 }),
        offer({ supplier_id: "b", preferred: true }),
      ])
    )
    expect(supplierOf(r)).toEqual(["b"])
    const reversed = routeOrder(
      input([
        offer({ supplier_id: "b", preferred: true }),
        offer({ supplier_id: "a", cost_minor: 900 }),
      ])
    )
    expect(supplierOf(reversed)).toEqual(["b"])
  })

  it("then lowest cost", () => {
    const r = routeOrder(
      input([
        offer({ supplier_id: "a", cost_minor: 1010 }),
        offer({ supplier_id: "b", cost_minor: 1000 }),
      ])
    )
    expect(supplierOf(r)).toEqual(["b"])
  })

  it("then higher reliability, null last", () => {
    const pick = (a: number | null, b: number | null) =>
      supplierOf(
        routeOrder(
          input([
            offer({ supplier_id: "a", reliability_bp: a }),
            offer({ supplier_id: "b", reliability_bp: b }),
          ])
        )
      )
    expect(pick(100, 200)).toEqual(["b"])
    expect(pick(200, 100)).toEqual(["a"])
    expect(pick(null, 1)).toEqual(["b"])
    expect(pick(1, null)).toEqual(["a"])
  })

  it("then supplier_id, then supplier_variant_ref", () => {
    expect(
      supplierOf(
        routeOrder(
          input([offer({ supplier_id: "b" }), offer({ supplier_id: "a" })])
        )
      )
    ).toEqual(["a"])
    const r = routeOrder(
      input([
        offer({ supplier_variant_ref: "y" }),
        offer({ supplier_variant_ref: "x" }),
        offer({ supplier_variant_ref: "z" }),
      ])
    )
    expect(r).toMatchObject({
      groups: [{ lines: [{ supplier_variant_ref: "x" }] }],
    })
  })

  it("splits lines over suppliers, groups sorted, lines in input order, exact costs", () => {
    const r = routeOrder(
      input(
        [
          offer({
            supplier_id: "sb",
            cost_minor: 500,
            supplier_variant_ref: "rb",
          }),
          offer({
            variant_id: "v2",
            supplier_id: "sa",
            cost_minor: 700,
            supplier_variant_ref: "ra2",
          }),
          offer({
            variant_id: "v3",
            supplier_id: "sb",
            cost_minor: 10,
            supplier_variant_ref: "rb3",
          }),
        ],
        {
          lines: [
            { order_line_id: "l1", variant_id: "v1", quantity: 2 },
            { order_line_id: "l2", variant_id: "v2", quantity: 3 },
            { order_line_id: "l3", variant_id: "v3", quantity: 1 },
          ],
        }
      )
    )
    expect(r).toEqual({
      status: "routed",
      groups: [
        {
          supplier_id: "sa",
          lines: [
            {
              order_line_id: "l2",
              supplier_variant_ref: "ra2",
              quantity: 3,
              expected_cost_minor: 2100,
              currency: "eur",
            },
          ],
        },
        {
          supplier_id: "sb",
          lines: [
            {
              order_line_id: "l1",
              supplier_variant_ref: "rb",
              quantity: 2,
              expected_cost_minor: 1000,
              currency: "eur",
            },
            {
              order_line_id: "l3",
              supplier_variant_ref: "rb3",
              quantity: 1,
              expected_cost_minor: 10,
              currency: "eur",
            },
          ],
        },
      ],
    })
  })

  it("throws when the expected cost is not a safe integer", () => {
    const big = Number.MAX_SAFE_INTEGER
    expect(() =>
      routeOrder(
        input([offer({ cost_minor: big, approved_cost_minor: big })], {
          lines: [{ order_line_id: "l1", variant_id: "v1", quantity: 2 }],
        })
      )
    ).toThrow(/invalid_money/)
  })
})

describe("choice with allow_split false", () => {
  const two = {
    lines: [
      { order_line_id: "l1", variant_id: "v1", quantity: 1 },
      { order_line_id: "l2", variant_id: "v2", quantity: 1 },
    ],
    rules: { max_stock_age_s: 3600, allow_split: false },
  }
  const o2 = (p: Partial<RoutingOffer>) => offer({ variant_id: "v2", ...p })

  it("only suppliers covering every line are candidates", () => {
    const r = routeOrder(
      input(
        [
          offer({ supplier_id: "a", cost_minor: 1 }),
          offer({ supplier_id: "b", cost_minor: 1000 }),
          o2({ supplier_id: "b", cost_minor: 1000 }),
        ],
        two
      )
    )
    expect(supplierOf(r)).toEqual(["b"])
  })

  it("picks per line the best offer of the candidate (preferred, then cost)", () => {
    const r = routeOrder(
      input(
        [
          offer({
            supplier_id: "a",
            supplier_variant_ref: "x",
            cost_minor: 900,
          }),
          offer({
            supplier_id: "a",
            supplier_variant_ref: "y",
            cost_minor: 1000,
            preferred: true,
          }),
          o2({ supplier_id: "a" }),
        ],
        two
      )
    )
    expect(r).toMatchObject({
      groups: [
        {
          lines: [
            { supplier_variant_ref: "y" },
            { supplier_variant_ref: "ref1" },
          ],
        },
      ],
    })
  })

  it("chooses the lowest total, even over a preferred offer", () => {
    const r = routeOrder(
      input(
        [
          offer({ supplier_id: "a", cost_minor: 1200, preferred: true }),
          o2({ supplier_id: "a", cost_minor: 1200 }),
          offer({ supplier_id: "b", cost_minor: 1000 }),
          o2({ supplier_id: "b", cost_minor: 1000 }),
        ],
        two
      )
    )
    expect(supplierOf(r)).toEqual(["b"])
    const reversed = routeOrder(
      input(
        [
          offer({ supplier_id: "b", cost_minor: 1000 }),
          o2({ supplier_id: "b", cost_minor: 1000 }),
          offer({ supplier_id: "a", cost_minor: 1200, preferred: true }),
          o2({ supplier_id: "a", cost_minor: 1200 }),
        ],
        two
      )
    )
    expect(supplierOf(reversed)).toEqual(["b"])
  })

  it("ties go to the higher max reliability (null last), then supplier_id", () => {
    const mk = (ra: number | null, rb: number | null) =>
      supplierOf(
        routeOrder(
          input(
            [
              offer({ supplier_id: "a", reliability_bp: ra }),
              o2({ supplier_id: "a", reliability_bp: null }),
              offer({ supplier_id: "b", reliability_bp: rb }),
              o2({ supplier_id: "b", reliability_bp: null }),
            ],
            two
          )
        )
      )
    expect(mk(100, 200)).toEqual(["b"])
    expect(mk(200, 100)).toEqual(["a"])
    expect(mk(null, 100)).toEqual(["b"])
    expect(mk(100, null)).toEqual(["a"])
    expect(mk(100, 100)).toEqual(["a"])
    expect(mk(null, null)).toEqual(["a"])
    const reversed = (ra: number | null, rb: number | null) =>
      supplierOf(
        routeOrder(
          input(
            [
              offer({ supplier_id: "b", reliability_bp: rb }),
              o2({ supplier_id: "b", reliability_bp: null }),
              offer({ supplier_id: "a", reliability_bp: ra }),
              o2({ supplier_id: "a", reliability_bp: null }),
            ],
            two
          )
        )
      )
    expect(reversed(100, 200)).toEqual(["b"])
    expect(reversed(200, 100)).toEqual(["a"])
    expect(reversed(null, 100)).toEqual(["b"])
    expect(reversed(100, null)).toEqual(["a"])
  })

  it("candidate reliability is the max over its chosen offers", () => {
    const r = routeOrder(
      input(
        [
          offer({ supplier_id: "a", reliability_bp: 100 }),
          o2({ supplier_id: "a", reliability_bp: 900 }),
          offer({ supplier_id: "b", reliability_bp: 500 }),
          o2({ supplier_id: "b", reliability_bp: 500 }),
        ],
        two
      )
    )
    expect(supplierOf(r)).toEqual(["a"])
  })

  it("blocks with split_not_allowed on every line when no single supplier covers all", () => {
    const r = routeOrder(
      input([offer({ supplier_id: "a" }), o2({ supplier_id: "b" })], two)
    )
    expect(r).toEqual({
      status: "blocked",
      reasons: [
        { order_line_id: "l1", code: "split_not_allowed" },
        { order_line_id: "l2", code: "split_not_allowed" },
      ],
    })
  })

  it("a line without any eligible offer blocks with its own code, never split_not_allowed", () => {
    const r = routeOrder(
      input(
        [
          offer({ supplier_id: "a" }),
          o2({ supplier_id: "b", sellable: "unknown" }),
        ],
        two
      )
    )
    expect(r).toEqual({
      status: "blocked",
      reasons: [{ order_line_id: "l2", code: "stock_unknown" }],
    })
  })
})

describe("invalid input", () => {
  const bad: [string, (i: RoutingInput) => unknown][] = [
    ["no lines", (i) => ({ ...i, lines: [] })],
    [
      "zero quantity",
      (i) => ({ ...i, lines: [{ ...i.lines[0], quantity: 0 }] }),
    ],
    [
      "quantity over 1000",
      (i) => ({ ...i, lines: [{ ...i.lines[0], quantity: 1001 }] }),
    ],
    [
      "fractional quantity",
      (i) => ({ ...i, lines: [{ ...i.lines[0], quantity: 1.5 }] }),
    ],
    [
      "float cost",
      (i) => ({ ...i, offers: [{ ...i.offers[0], cost_minor: 1.5 }] }),
    ],
    [
      "negative cost",
      (i) => ({ ...i, offers: [{ ...i.offers[0], cost_minor: -1 }] }),
    ],
    [
      "unsafe cost",
      (i) => ({ ...i, offers: [{ ...i.offers[0], cost_minor: 2 ** 60 }] }),
    ],
    [
      "bp too large",
      (i) => ({
        ...i,
        offers: [{ ...i.offers[0], reliability_bp: 1_000_001 }],
      }),
    ],
    ["upper case currency", (i) => ({ ...i, currency: "EUR" })],
    ["lower case country", (i) => ({ ...i, destination_country: "de" })],
    ["bad now", (i) => ({ ...i, now: "yesterday" })],
    ["extra key", (i) => ({ ...i, extra: 1 })],
    [
      "extra offer key",
      (i) => ({ ...i, offers: [{ ...i.offers[0], extra: 1 }] }),
    ],
    ["missing rules", (i) => ({ ...i, rules: undefined })],
  ]
  it.each(bad)("rejects %s with a 400", (_n, mutate) => {
    try {
      routeOrder(mutate(input([offer()])) as RoutingInput)
      throw new Error("expected throw")
    } catch (e) {
      expect(e).toMatchObject({ code: "invalid_routing_input", status: 400 })
    }
  })

  it("accepts a valid input through the schema", () => {
    expect(routingInputSchema.safeParse(input([offer()])).success).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const arbOffer = fc.record({
  variant_id: fc.constantFrom("v1", "v2", "v3"),
  supplier_id: fc.constantFrom("s1", "s2", "s3"),
  supplier_variant_ref: fc.constantFrom("r1", "r2"),
  supplier_active: fc.boolean(),
  link_quarantined: fc.boolean(),
  sellable: fc.constantFrom(
    "in_stock",
    "in_stock",
    "in_stock",
    "out_of_stock",
    "unknown"
  ),
  stock_observed_at: fc.option(fc.integer({ min: -100, max: 7200 }).map(iso), {
    nil: null,
  }),
  cost_minor: fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }),
  cost_currency: fc.constantFrom("eur", "eur", "EUR", "usd", null),
  approved_cost_minor: fc.option(fc.integer({ min: 0, max: 5000 }), {
    nil: null,
  }),
  cost_alert_threshold_bp: fc.integer({ min: 0, max: 5000 }),
  ships_to: fc.option(fc.subarray(["DE", "FR", "NL"]), { nil: null }),
  reliability_bp: fc.option(fc.integer({ min: 0, max: 10000 }), { nil: null }),
  preferred: fc.boolean(),
}) as fc.Arbitrary<RoutingOffer>

const arbInput = fc
  .record({
    offers: fc.array(arbOffer, { maxLength: 14 }),
    lineVariants: fc.array(fc.constantFrom("v1", "v2", "v3"), {
      minLength: 1,
      maxLength: 4,
    }),
    quantities: fc.array(fc.integer({ min: 1, max: 1000 }), {
      minLength: 4,
      maxLength: 4,
    }),
    allow_split: fc.boolean(),
    max_age: fc.integer({ min: 0, max: 3600 }),
  })
  .map((r): RoutingInput =>
    input(r.offers, {
      lines: r.lineVariants.map((variant_id, i) => ({
        order_line_id: `l${i}`,
        variant_id,
        quantity: r.quantities[i],
      })),
      rules: { max_stock_age_s: r.max_age, allow_split: r.allow_split },
    })
  )

// Independent re-statement of eligibility, using floats only for test-side
// comparison of values that stay far below 2^53.
function eligible(o: RoutingOffer, i: RoutingInput): boolean {
  if (!o.supplier_active || o.link_quarantined || o.sellable !== "in_stock")
    return false
  if (o.stock_observed_at === null) return false
  const age = (Date.parse(i.now) - Date.parse(o.stock_observed_at)) / 1000
  if (age < 0 || age > i.rules.max_stock_age_s) return false
  if (o.cost_minor === null || o.cost_currency === null) return false
  if (o.cost_currency.toLowerCase() !== i.currency) return false
  const a = o.approved_cost_minor
  if (a === null || a <= 0) return false
  if (
    o.cost_minor > a &&
    Math.floor(((o.cost_minor - a) * 10000) / a) > o.cost_alert_threshold_bp
  )
    return false
  return o.ships_to !== null && o.ships_to.includes(i.destination_country)
}

describe("routing properties", () => {
  it("never routes to an ineligible offer and never changes lines", () => {
    fc.assert(
      fc.property(arbInput, (inp) => {
        const r = routeOrder(inp)
        if (r.status === "blocked") {
          expect(r.reasons.length).toBeGreaterThan(0)
          return
        }
        const seen = new Map<string, number>()
        for (const g of r.groups) {
          for (const l of g.lines) {
            seen.set(l.order_line_id, (seen.get(l.order_line_id) ?? 0) + 1)
            const line = inp.lines.find(
              (x) => x.order_line_id === l.order_line_id
            )!
            expect(l.quantity).toBe(line.quantity)
            expect(l.currency).toBe(inp.currency)
            const chosen = inp.offers.find(
              (o) =>
                o.variant_id === line.variant_id &&
                o.supplier_id === g.supplier_id &&
                o.supplier_variant_ref === l.supplier_variant_ref &&
                eligible(o, inp)
            )
            expect(chosen).toBeDefined()
            expect(l.expected_cost_minor).toBe(
              (chosen as RoutingOffer).cost_minor! * line.quantity
            )
          }
        }
        expect([...seen.keys()].sort()).toEqual(
          inp.lines.map((l) => l.order_line_id).sort()
        )
        for (const n of seen.values()) expect(n).toBe(1)
        const ids = r.groups.map((g) => g.supplier_id)
        expect(ids).toEqual([...ids].sort())
        expect(new Set(ids).size).toBe(ids.length)
      }),
      { numRuns: 400 }
    )
  })

  it("blocks the whole order when any line has no eligible offer", () => {
    fc.assert(
      fc.property(arbInput, (inp) => {
        const dead = inp.lines.filter(
          (l) =>
            !inp.offers.some(
              (o) => o.variant_id === l.variant_id && eligible(o, inp)
            )
        )
        const r = routeOrder(inp)
        if (dead.length > 0) {
          expect(r.status).toBe("blocked")
          if (r.status === "blocked") {
            expect(r.reasons.map((x) => x.order_line_id)).toEqual(
              dead.map((l) => l.order_line_id)
            )
            expect(r.reasons.every((x) => x.code !== "split_not_allowed")).toBe(
              true
            )
          }
        }
      }),
      { numRuns: 400 }
    )
  })

  it("is deterministic, also under shuffled offers", () => {
    fc.assert(
      fc.property(arbInput, fc.infiniteStream(fc.nat()), (inp, rnd) => {
        const first = routeOrder(inp)
        expect(routeOrder(inp)).toEqual(first)
        const it = rnd[Symbol.iterator]()
        const shuffled = inp.offers
          .map((o) => ({ o, k: it.next().value as number }))
          .sort((a, b) => a.k - b.k)
          .map((x) => x.o)
        // offers equal in every ordering key could be swapped; make refs unique per supplier to compare
        const unique = new Set(
          inp.offers.map(
            (o) => `${o.variant_id}|${o.supplier_id}|${o.supplier_variant_ref}`
          )
        )
        if (unique.size === inp.offers.length) {
          expect(routeOrder({ ...inp, offers: shuffled })).toEqual(first)
        }
      }),
      { numRuns: 400 }
    )
  })

  it("allow_split false yields at most one group, and split_not_allowed covers every line", () => {
    fc.assert(
      fc.property(arbInput, (inp) => {
        const r = routeOrder({
          ...inp,
          rules: { ...inp.rules, allow_split: false },
        })
        if (r.status === "routed") expect(r.groups.length).toBe(1)
        else if (r.reasons.some((x) => x.code === "split_not_allowed")) {
          expect(r.reasons.map((x) => x.order_line_id)).toEqual(
            inp.lines.map((l) => l.order_line_id)
          )
        }
      }),
      { numRuns: 400 }
    )
  })
})
