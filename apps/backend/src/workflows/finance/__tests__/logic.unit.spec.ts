import { RecordingExceptionPort } from "../../../lib/ops/exception-port"
import {
  collectReconInput,
  openDiscrepancyExceptions,
  PAYMENT_FIELDS,
  RECON_MAX_PROVIDER_REFUNDS,
  type RefundReads,
  type GraphQuery,
} from "../logic"

const input = {
  store_id: "sc_a",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-02T00:00:00Z",
  requested_by: "user_1",
}

function fakes(
  orders: any[],
  ledgerIds: string[],
  ledgerCounts: Record<string, number> = {}
) {
  const calls: any[] = []
  const query: GraphQuery = {
    async graph(args) {
      calls.push(args)
      if (args.fields.length === 1)
        return {
          data: orders
            .filter((o) => o.sales_channel_id === input.store_id)
            .map((o) => ({ id: o.id })),
        }
      const ids = (args.filters as { id: string[] }).id
      const found = orders.filter((o) => ids.includes(o.id))
      if (args.fields.length === 2)
        return {
          data: found.map((o) => ({
            id: o.id,
            sales_channel_id: o.sales_channel_id,
          })),
        }
      return { data: found }
    },
  }
  const ledger = {
    orderIdsInPeriod: async () => ledgerIds,
    listEntries: async (f: { order_id: string }) => ({
      count: ledgerCounts[f.order_id] ?? 0,
    }),
  }
  return { query, ledger, calls }
}
const paid = (id: string, sc = "sc_a") => ({
  id,
  sales_channel_id: sc,
  currency_code: "eur",
  payment_collections: [
    {
      payments: [
        { currency_code: "eur", captures: [{ amount: 10 }], refunds: [] },
      ],
    },
  ],
})

describe("reconciliation workflow logic", () => {
  it("covers ledger orders, store orders and explicit orders, with facts", async () => {
    const f = fakes(
      [paid("o_b"), paid("o_c"), paid("o_x", "sc_other")],
      ["o_a", "o_b"]
    )
    const out = await collectReconInput(
      f.query,
      f.ledger,
      { ...input, order_ids: ["o_c", "o_c"] },
      10
    )
    expect(out.map((o) => o.order_id)).toEqual(["o_a", "o_b", "o_c"])
    expect(out[0]).toEqual({
      order_id: "o_a",
      facts: null,
      facts_reason: "no_payments",
      supplier_orders: null,
      provider_refunds: null,
    })
    expect(out[1].facts).toEqual({
      order_id: "o_b",
      currency: "eur",
      captured_minor: 1000,
      refunds: [],
    })
    expect(f.calls[1]).toEqual({
      entity: "order",
      fields: ["id", "sales_channel_id"],
      filters: { id: ["o_a", "o_b", "o_c"] },
    })
    // o_a is unknown to Medusa: its payments are not requested.
    expect(f.calls[2]).toEqual({
      entity: "order",
      fields: PAYMENT_FIELDS,
      filters: { id: ["o_b", "o_c"] },
    })
  })
  it("refuses an explicit order of another store unless the store's ledger has it", async () => {
    const f = fakes([paid("o_x", "sc_other")], [], { o_y: 1 })
    await expect(
      collectReconInput(f.query, f.ledger, { ...input, order_ids: ["o_x"] }, 10)
    ).rejects.toMatchObject({ code: "order_not_in_store", status: 404 })
    const g = fakes([paid("o_y", "sc_other")], [], { o_y: 1 })
    expect(
      await collectReconInput(
        g.query,
        g.ledger,
        { ...input, order_ids: ["o_y"] },
        10
      )
    ).toEqual([
      {
        order_id: "o_y",
        facts: null,
        facts_reason: "order_store_mismatch",
        supplier_orders: null,
        provider_refunds: null,
      },
    ])
  })
  it("never reads payments of an order that Medusa files under another store", async () => {
    const f = fakes([paid("o_z", "sc_other")], ["o_z"])
    const out = await collectReconInput(f.query, f.ledger, input, 10)
    expect(out).toEqual([
      {
        order_id: "o_z",
        facts: null,
        facts_reason: "order_store_mismatch",
        supplier_orders: null,
        provider_refunds: null,
      },
    ])
    expect(f.calls.some((c) => c.fields === PAYMENT_FIELDS)).toBe(false)
  })
  it("refuses more orders than the cap and skips Medusa when there is nothing", async () => {
    const f = fakes([], ["a", "b", "c"])
    await expect(
      collectReconInput(f.query, f.ledger, input, 2)
    ).rejects.toMatchObject({ code: "scope_too_large" })
    const g = fakes([], [])
    expect(await collectReconInput(g.query, g.ledger, input, 2)).toEqual([])
    expect(g.calls).toHaveLength(1)
  })
  it("reads succeeded post-purchase refunds per order as provider facts (AG-009-08)", async () => {
    const f = fakes([paid("o_b"), paid("o_x", "sc_other")], ["o_b", "o_x"], {
      o_x: 1,
    })
    const calls: any[] = []
    const row = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      order_id: "o_b",
      store_id: "sc_a",
      status: "succeeded",
      currency: "eur",
      amount_minor: 250,
      provider_refund_id: `re_${id}`,
      ...over,
    })
    const refunds: RefundReads = {
      async listRefunds(filter) {
        calls.push(filter)
        return filter.order_id === "o_b"
          ? [
              row("pprfd_2", { provider_refund_id: null }),
              row("pprfd_1"),
              // Defence in depth: rows of another order or state are dropped.
              row("pprfd_3", { order_id: "o_other" }),
              row("pprfd_4", { status: "failed" }),
            ]
          : []
      },
    }
    const out = await collectReconInput(
      f.query,
      f.ledger,
      input,
      10,
      null,
      refunds
    )
    // Only this store's orders are read, always with status succeeded.
    expect(calls).toEqual([
      {
        store_id: "sc_a",
        order_id: "o_b",
        status: "succeeded",
        limit: RECON_MAX_PROVIDER_REFUNDS,
      },
    ])
    expect(out.find((o) => o.order_id === "o_b")?.provider_refunds).toEqual([
      {
        refund_request_id: "pprfd_1",
        source_ref: "stripe_test:re_pprfd_1",
        currency: "eur",
        amount_minor: 250,
      },
      {
        refund_request_id: "pprfd_2",
        source_ref: "stripe_test:pprfd_2",
        currency: "eur",
        amount_minor: 250,
      },
    ])
    expect(out.find((o) => o.order_id === "o_x")?.provider_refunds).toBeNull()
  })

  it("reports provider refunds as not read when the page may be truncated", async () => {
    const f = fakes([paid("o_b")], ["o_b"])
    const full: RefundReads = {
      listRefunds: async () =>
        Array.from({ length: RECON_MAX_PROVIDER_REFUNDS }, (_, i) => ({
          id: `pprfd_${i}`,
          order_id: "o_b",
          store_id: "sc_a",
          status: "succeeded",
          currency: "eur",
          amount_minor: 1,
          provider_refund_id: `re_${i}`,
        })),
    }
    const out = await collectReconInput(
      f.query,
      f.ledger,
      input,
      10,
      null,
      full
    )
    expect(out[0].provider_refunds).toBeNull()
  })

  it("opens one deduped exception per discrepancy", async () => {
    const port = new RecordingExceptionPort()
    const run = { id: "recrun_1", rule_version: "recon-v1" } as never
    const d = {
      id: "recdis_1",
      run_id: "recrun_1",
      store_id: "sc_a",
      order_id: "o_a",
      code: "refunds_exceed_captures",
      ref: "refunds",
      expected_minor: 1,
      actual_minor: 2,
      currency: "eur",
      details: {},
      dedupe_key: "k1",
    } as never
    const out = await openDiscrepancyExceptions(port, run, [
      d,
      { ...(d as object), id: "recdis_2" } as never,
    ])
    expect(out).toEqual([
      { discrepancy_id: "recdis_1", exception_id: "exc_1", created: true },
      { discrepancy_id: "recdis_2", exception_id: "exc_1", created: false },
    ])
    expect(port.opened[0]).toMatchObject({
      kind: "reconciliation_discrepancy",
      severity: "critical",
      subject_id: "recdis_1",
      retry_eligible: false,
      reason_code: "refunds_exceed_captures",
    })
  })
})
