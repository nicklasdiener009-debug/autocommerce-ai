import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST, refundLinesOf } from "../order-refunds/route"
import { orderRefundBody } from "../shared"

jest.mock("../../../../../lib/analytics/read", () => {
  const actual = jest.requireActual("../../../../../lib/analytics/read")
  return {
    ...actual,
    containerMeasurementSource: () => ({
      storeExists: async (id: string) => id === "sc_1",
    }),
  }
})

const ORDER = {
  id: "order_1",
  sales_channel_id: "sc_1",
  currency_code: "eur",
  items: [
    { id: "ordli_b", total: 10.02, tax_lines: [{ rate: 21 }] },
    { id: "ordli_a", total: "3.33", tax_lines: [{ rate: 21 }] },
  ],
}

function call(
  body: unknown,
  order: unknown = ORDER,
  auth?: unknown,
  replayed = false
) {
  const out: { status: number; body: any } = { status: 200, body: undefined }
  const res = {
    status(s: number) {
      out.status = s
      return res
    },
    json(b: unknown) {
      out.body = b
      return res
    },
  }
  const at = new Date("2026-12-12T00:00:00Z")
  const addOrderRefund = jest.fn(async (input: any) => ({
    refund: {
      id: "mordref_1",
      store_id: input.store_id,
      order_id: input.order_id,
      gross_refund_minor: input.gross_refund_minor,
      idempotency_key: input.idempotency_key,
      entered_by: input.entered_by,
      entered_at: at,
    },
    entries: replayed
      ? []
      : input.entries.map((i: any, n: number) => ({
          id: `ment_${n}`,
          ...i,
          entered_at: at,
        })),
    replayed,
  }))
  const graph = jest.fn(async () => ({ data: order ? [order] : [] }))
  const modules: Record<string, unknown> = {
    [Modules.USER]: {
      listUsers: async ({ id }: { id: string }) =>
        id === "user_1" ? [{ id }] : [],
    },
    commerce_analytics: { addOrderRefund },
    [ContainerRegistrationKeys.QUERY]: { graph },
  }
  const req = {
    body,
    query: {},
    params: {},
    auth_context: auth ?? { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => modules[k] },
  }
  return POST(req as any, res as any).then(() => ({
    ...out,
    addOrderRefund,
    graph,
  }))
}

const BODY = {
  store_id: "sc_1",
  order_id: "order_1",
  gross_refund_minor: "250",
  expected_previous_gross_minor: "0",
  idempotency_key: "refund:order_1:1",
  source_note_code: "stripe_dashboard",
}

describe("POST /admin/ac/measurement/order-refunds (refund-split-v1)", () => {
  it("splits the order refund and appends one refund_minor per line in one call", async () => {
    const r = await call(BODY)
    expect(r.status).toBe(201)
    expect(r.body.rule).toBe("refund-split-v1")
    expect(r.body.lines).toEqual([
      {
        line_id: "ordli_a",
        gross_minor: "62",
        excl_vat_minor: "51",
        vat_minor: "11",
      },
      {
        line_id: "ordli_b",
        gross_minor: "188",
        excl_vat_minor: "156",
        vat_minor: "32",
      },
    ])
    expect(r.body.replayed).toBe(false)
    expect(r.addOrderRefund).toHaveBeenCalledTimes(1)
    const call0 = (r.addOrderRefund.mock.calls[0] as any[])[0]
    expect(call0).toMatchObject({
      store_id: "sc_1",
      order_id: "order_1",
      gross_refund_minor: "250",
      expected_previous_gross_minor: "0",
      idempotency_key: "refund:order_1:1",
      entered_by: "user_1",
    })
    expect(call0.entries).toEqual([
      {
        kind: "refund_minor",
        store_id: "sc_1",
        order_id: "order_1",
        order_line_id: "ordli_a",
        value: "51",
        source_note_code: "stripe_dashboard",
        entered_by: "user_1",
      },
      {
        kind: "refund_minor",
        store_id: "sc_1",
        order_id: "order_1",
        order_line_id: "ordli_b",
        value: "156",
        source_note_code: "stripe_dashboard",
        entered_by: "user_1",
      },
    ])
    expect(r.body.entries[0].entered_at).toBe("2026-12-12T00:00:00.000Z")
    // Reads lines and rates only: no address, email or customer.
    const fields = (r.graph.mock.calls[0] as any)[0].fields as string[]
    expect(fields.some((f) => /email|address|customer/.test(f))).toBe(false)
  })

  it("answers 404 for an unknown store, an unknown order and another store's order", async () => {
    expect((await call({ ...BODY, store_id: "sc_9" })).body.code).toBe(
      "store_not_found"
    )
    const none = await call(BODY, null)
    expect([none.status, none.body.code]).toEqual([404, "order_not_found"])
    const other = await call(BODY, { ...ORDER, sales_channel_id: "sc_2" })
    expect([other.status, other.body.code]).toEqual([404, "order_not_found"])
    expect(other.addOrderRefund).not.toHaveBeenCalled()
  })

  it("refuses an unmeasurable order (409) and a refund above the line totals (400)", async () => {
    const usd = await call(BODY, { ...ORDER, currency_code: "usd" })
    expect([usd.status, usd.body.code]).toEqual([409, "order_not_measurable"])
    const big = await call({ ...BODY, gross_refund_minor: "1336" })
    expect([big.status, big.body.code]).toEqual([400, "refund_exceeds_lines"])
    expect(big.addOrderRefund).not.toHaveBeenCalled()
  })

  it("answers a replay with 200 and what was stored, writing nothing", async () => {
    const r = await call(BODY, ORDER, undefined, true)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      rule: "refund-split-v1",
      replayed: true,
      refund: expect.objectContaining({
        gross_refund_minor: "250",
        entered_at: "2026-12-12T00:00:00.000Z",
      }),
    })
  })

  it("passes the module's 409s on (reused key, failed precondition)", async () => {
    const { CommerceAnalyticsError } = jest.requireActual(
      "../../../../../modules/commerce-analytics"
    )
    for (const code of [
      "idempotency_key_reused",
      "refund_precondition_failed",
    ]) {
      const out: any = {}
      const res: any = {
        status: (s: number) => ((out.status = s), res),
        json: (b: unknown) => ((out.body = b), res),
      }
      const modules: Record<string, unknown> = {
        [Modules.USER]: { listUsers: async () => [{ id: "user_1" }] },
        commerce_analytics: {
          addOrderRefund: async () => {
            throw new CommerceAnalyticsError(code, 409, "x")
          },
        },
        [ContainerRegistrationKeys.QUERY]: {
          graph: async () => ({ data: [ORDER] }),
        },
      }
      await POST(
        {
          body: BODY,
          auth_context: { actor_type: "user", actor_id: "user_1" },
          scope: { resolve: (k: string) => modules[k] },
        } as any,
        res
      )
      expect([out.status, out.body.code]).toEqual([409, code])
    }
  })

  it("needs a signed-in user and a strict body", async () => {
    const key = await call(BODY, ORDER, {
      actor_type: "api-key",
      actor_id: "apk_1",
    })
    expect(key.status).toBe(403)
    for (const bad of [
      { ...BODY, gross_refund_minor: "-1" },
      { ...BODY, gross_refund_minor: "2.50" },
      { ...BODY, extra: 1 },
      { ...BODY, order_id: undefined },
      { ...BODY, idempotency_key: undefined },
      { ...BODY, idempotency_key: "short" },
      { ...BODY, expected_previous_gross_minor: "-1" },
    ])
      expect(orderRefundBody.safeParse(bad).success).toBe(false)
  })
})

describe("refundLinesOf", () => {
  it("takes EUR lines with a whole-cent total and a VAT rate", () => {
    expect(refundLinesOf(ORDER)).toEqual([
      { line_id: "ordli_b", total: "1002", vat_bp: "2100" },
      { line_id: "ordli_a", total: "333", vat_bp: "2100" },
    ])
  })
  it("is null for another currency, no lines, a missing rate or an unreadable total", () => {
    expect(refundLinesOf({ ...ORDER, currency_code: "usd" })).toBeNull()
    expect(refundLinesOf({ ...ORDER, items: [] })).toBeNull()
    expect(refundLinesOf({ ...ORDER, items: undefined })).toBeNull()
    // An untaxed line whose tax total is missing, unreadable or not 0, or
    // whose tax lines were not read, is inconsistent: fail closed.
    for (const item of [
      { id: "l", total: 1, tax_lines: [] },
      { id: "l", total: 1, tax_lines: [], tax_total: "x" },
      { id: "l", total: 1, tax_lines: [], tax_total: 0.21 },
      { id: "l", total: 1, tax_total: 0 },
      { id: "l", total: 1, tax_lines: null, tax_total: 0 },
      { id: "l", total: 1, tax_lines: [{ rate: 0 }], tax_total: 0.21 },
      { id: "l", total: 1, tax_lines: [{ rate: -1 }], tax_total: 0 },
    ])
      expect(refundLinesOf({ ...ORDER, items: [item as any] })).toBeNull()
    expect(
      refundLinesOf({
        ...ORDER,
        items: [{ id: "l", total: 1, tax_lines: [{ rate: "x" }] }],
      })
    ).toBeNull()
    expect(
      refundLinesOf({
        ...ORDER,
        items: [{ id: "l", total: "1.005", tax_lines: [{ rate: 21 }] }],
      })
    ).toBeNull()
  })
})

describe("untaxed lines (0 % bucket)", () => {
  const MIXED = {
    ...ORDER,
    items: [
      {
        id: "ordli_a",
        total: "12.10",
        tax_total: "2.10",
        tax_lines: [{ rate: 21 }],
      },
      { id: "ordli_b", total: 5, tax_total: 0, tax_lines: [] },
      {
        id: "ordli_c",
        total: "2.00",
        tax_total: { value: "0" },
        tax_lines: [{ rate: 0 }],
      },
      { id: "ordli_d", total: "1.00", tax_lines: [{ rate: "0" }] },
    ],
  }

  it("reads an untaxed line with a 0 tax total, and an explicit 0 % line, as 0 %", () => {
    expect(refundLinesOf(MIXED)).toEqual([
      { line_id: "ordli_a", total: "1210", vat_bp: "2100" },
      { line_id: "ordli_b", total: "500", vat_bp: "0" },
      { line_id: "ordli_c", total: "200", vat_bp: "0" },
      { line_id: "ordli_d", total: "100", vat_bp: "0" },
    ])
  })

  it("splits a mixed order per rate, the lines adding up to the refund to the cent", async () => {
    for (const gross of ["1", "999", "1000", "1337", "2009", "2010"]) {
      const r = await call({ ...BODY, gross_refund_minor: gross }, MIXED)
      expect(r.status).toBe(201)
      const lines = r.body.lines as any[]
      const sum = (k: string) => lines.reduce((a, l) => a + BigInt(l[k]), 0n)
      expect(String(sum("gross_minor"))).toBe(gross)
      expect(sum("excl_vat_minor") + sum("vat_minor")).toBe(BigInt(gross))
      // 0 % lines carry no VAT; the 21 % line's credit is one rounding.
      for (const l of lines.filter((l) => l.line_id !== "ordli_a"))
        expect(l.vat_minor).toBe("0")
      const a = lines.find((l) => l.line_id === "ordli_a")
      const g = BigInt(a.gross_minor)
      expect(BigInt(a.excl_vat_minor)).toBe((2n * g * 10000n + 12100n) / 24200n)
    }
    const full = await call({ ...BODY, gross_refund_minor: "2010" }, MIXED)
    expect(full.body.lines).toEqual([
      {
        line_id: "ordli_a",
        gross_minor: "1210",
        excl_vat_minor: "1000",
        vat_minor: "210",
      },
      {
        line_id: "ordli_b",
        gross_minor: "500",
        excl_vat_minor: "500",
        vat_minor: "0",
      },
      {
        line_id: "ordli_c",
        gross_minor: "200",
        excl_vat_minor: "200",
        vat_minor: "0",
      },
      {
        line_id: "ordli_d",
        gross_minor: "100",
        excl_vat_minor: "100",
        vat_minor: "0",
      },
    ])
    const fields = (full.graph.mock.calls[0] as any)[0].fields as string[]
    expect(fields).toContain("items.tax_total")
  })

  it("refuses an order whose untaxed line has a non-zero tax total (409)", async () => {
    const bad = await call(BODY, {
      ...ORDER,
      items: [
        ...ORDER.items,
        { id: "ordli_z", total: 5, tax_total: 0.5, tax_lines: [] },
      ],
    })
    expect([bad.status, bad.body.code]).toEqual([409, "order_not_measurable"])
    expect(bad.addOrderRefund).not.toHaveBeenCalled()
  })
})

describe("shipping refunds (4.7.2, PROPOSED)", () => {
  const SHIPPED = {
    ...ORDER,
    shipping_total: 5.95,
    shipping_methods: [{ id: "osm_1", total: 5.95, tax_lines: [{ rate: 19 }] }],
  }
  const SHIP_BODY = {
    ...BODY,
    shipping_refund_minor: "595",
    expected_previous_shipping_minor: "0",
  }

  it("splits the shipping refund over the methods without VAT, in the same call", async () => {
    const r = await call(SHIP_BODY, SHIPPED)
    expect(r.status).toBe(201)
    // 5.95 / 1.19 = 5.00 exactly; fully refunded keeps 0 cents.
    expect(r.body.shipping).toEqual([
      {
        line_id: "osm_1",
        gross_minor: "595",
        excl_vat_minor: "500",
        vat_minor: "95",
      },
    ])
    expect(r.body.shipping_refund_minor).toBe("595")
    const call0 = (r.addOrderRefund.mock.calls[0] as any[])[0]
    expect(call0).toMatchObject({
      shipping_refund_minor: "595",
      expected_previous_shipping_minor: "0",
    })
    expect(call0.entries.map((e: any) => [e.order_line_id, e.value])).toEqual([
      ["ordli_a", "51"],
      ["ordli_b", "156"],
      ["osm_1", "500"],
    ])
  })

  it("splits a partial shipping refund over methods at mixed VAT rates, per rate (B105-09)", async () => {
    // Lines at 21 % and 9 %; NL 4.95 at 21 % plus a 3.00 method at 9 %.
    const MIXED = {
      ...ORDER,
      items: [
        { id: "ordli_b", total: 10.02, tax_lines: [{ rate: 21 }] },
        { id: "ordli_a", total: "3.33", tax_lines: [{ rate: 9 }] },
      ],
      shipping_total: 7.95,
      shipping_methods: [
        { id: "osm_b", total: 3, tax_lines: [{ rate: 9 }] },
        { id: "osm_a", total: 4.95, tax_lines: [{ rate: 21 }] },
      ],
    }
    const r = await call({ ...SHIP_BODY, shipping_refund_minor: "400" }, MIXED)
    expect(r.status).toBe(201)
    // 400 over 495:300 by largest remainder = 249 + 151 (leftover cent to
    // osm_b, remainder 750 > 45); each net of its own rate, half up:
    // 249 / 1.21 = 205.79 -> 206, 151 / 1.09 = 138.53 -> 139.
    expect(r.body.shipping).toEqual([
      {
        line_id: "osm_a",
        gross_minor: "249",
        excl_vat_minor: "206",
        vat_minor: "43",
      },
      {
        line_id: "osm_b",
        gross_minor: "151",
        excl_vat_minor: "139",
        vat_minor: "12",
      },
    ])
    const call0 = (r.addOrderRefund.mock.calls[0] as any[])[0]
    const ship = call0.entries.filter((e: any) =>
      e.order_line_id.startsWith("osm_")
    )
    expect(ship.map((e: any) => [e.order_line_id, e.value])).toEqual([
      ["osm_a", "206"],
      ["osm_b", "139"],
    ])
  })

  it("needs both expected_previous values with a shipping refund (400, IR-W2-86 L1)", async () => {
    const { expected_previous_shipping_minor: _s, ...noShip } = SHIP_BODY
    const { expected_previous_gross_minor: _g, ...noGross } = SHIP_BODY
    for (const b of [noShip, noGross]) {
      const r = await call(b, SHIPPED)
      expect([r.status, r.body.code]).toEqual([
        400,
        "shipping_refund_needs_preconditions",
      ])
      expect(r.addOrderRefund).not.toHaveBeenCalled()
    }
  })

  it("refuses a shipping refund above the shipping paid (400)", async () => {
    const r = await call(
      { ...SHIP_BODY, shipping_refund_minor: "596" },
      SHIPPED
    )
    expect(r.status).toBe(400)
    expect(r.body.code).toBe("refund_exceeds_shipping")
    expect(r.addOrderRefund).not.toHaveBeenCalled()
    // An order without shipping can refund 0 shipping, nothing more.
    const none = { ...ORDER, shipping_total: 0, shipping_methods: [] }
    expect(
      (await call({ ...SHIP_BODY, shipping_refund_minor: "0" }, none)).status
    ).toBe(201)
    expect(
      (await call({ ...SHIP_BODY, shipping_refund_minor: "1" }, none)).status
    ).toBe(400)
  })

  it("refuses unreadable shipping methods (409)", async () => {
    for (const methods of [
      undefined,
      [{ id: "osm_1", total: 5.95 }],
      [{ id: "osm_1", total: 4.95, tax_lines: [{ rate: 19 }] }],
      [{ id: "osm_1", total: 5.95, tax_lines: [], tax_total: 0.95 }],
    ]) {
      const r = await call(SHIP_BODY, { ...SHIPPED, shipping_methods: methods })
      expect(r.status).toBe(409)
      expect(r.body.code).toBe("order_not_measurable")
    }
  })

  it("leaves shipping alone when omitted (no shipping entries, null passed on)", async () => {
    const r = await call(BODY, SHIPPED)
    expect(r.status).toBe(201)
    expect(r.body.shipping).toBeUndefined()
    const call0 = (r.addOrderRefund.mock.calls[0] as any[])[0]
    expect(call0.shipping_refund_minor).toBeNull()
    expect(call0.entries).toHaveLength(2)
  })

  it("a refund above the line totals still cannot spill onto shipping", async () => {
    const r = await call({ ...SHIP_BODY, gross_refund_minor: "1336" }, SHIPPED)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe("refund_exceeds_lines")
  })

  it("strict body: shipping amounts must be amounts", () => {
    expect(
      orderRefundBody.safeParse({ ...SHIP_BODY, shipping_refund_minor: "-1" })
        .success
    ).toBe(false)
    expect(
      orderRefundBody.safeParse({ ...SHIP_BODY, shipping_refund_minor: "5.95" })
        .success
    ).toBe(false)
  })
})
