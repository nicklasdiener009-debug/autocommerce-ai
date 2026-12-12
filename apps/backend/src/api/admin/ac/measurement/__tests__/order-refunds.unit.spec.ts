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
    expect(
      refundLinesOf({ ...ORDER, items: [{ id: "l", total: 1, tax_lines: [] }] })
    ).toBeNull()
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
