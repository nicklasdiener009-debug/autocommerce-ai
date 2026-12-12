import {
  FinanceError,
  captureRefKey,
  isStripeProvider,
  paymentRefEntries,
  stripeKeyMode,
  refundRefKey,
  supplierCostEntry,
  supplierCostKey,
  type EntryInput,
} from "../../../lib/finance"
import { acceptedSupplierOrders, collectReconInput } from "../logic"
import { supplierOrderReads } from "../reconcile"
import {
  BACKFILL_MAX_ORDERS,
  backfillLedgerRefs,
  recordOrderPaymentRefs,
  recordPaymentRefs,
  recordSupplierCost,
} from "../producers"

const TEST_ENV = { STRIPE_TEST_SECRET_KEY: "sk_test_fixture" }

const NOW = new Date("2026-12-11T12:00:00Z")

const order = (over: Record<string, unknown> = {}) => ({
  id: "order_1",
  sales_channel_id: "sc_a",
  currency_code: "eur",
  payment_collections: [
    {
      payments: [
        {
          id: "pay_1",
          currency_code: "eur",
          provider_id: "pp_stripe_stripe",
          captures: [
            { id: "capt_1", amount: 12.5, created_at: "2026-12-10T10:00:00Z" },
            { id: "capt_2", amount: { value: "2" }, created_at: null },
          ],
          refunds: [
            { id: "ref_1", amount: "3.10", created_at: "2026-12-10T11:00:00Z" },
          ],
        },
      ],
    },
  ],
  ...over,
})

describe("paymentRefEntries", () => {
  it("writes one confirmed reference per capture and refund, keyed per source id", () => {
    const { entries, skipped } = paymentRefEntries(order(), NOW, "test")
    expect(skipped).toEqual([])
    expect(entries.map((e) => [e.kind, e.amount_minor, e.source_ref])).toEqual([
      ["customer_capture_ref", 1250, "capt_1"],
      ["customer_capture_ref", 200, "capt_2"],
      ["customer_refund_ref", -310, "ref_1"],
    ])
    expect(entries[0]).toMatchObject({
      store_id: "sc_a",
      order_id: "order_1",
      currency: "eur",
      status: "confirmed",
      source: "stripe_test",
      idempotency_key: captureRefKey("sc_a", "capt_1"),
      recorded_by: "ac_ledger_producer",
      occurred_at: new Date("2026-12-10T10:00:00Z"),
    })
    expect(entries[1].occurred_at).toEqual(NOW)
    expect(entries[2].idempotency_key).toBe(refundRefKey("sc_a", "ref_1"))
    expect(entries[2].idempotency_key).toBe("sc_a:customer_refund_ref:ref_1:v1")
  })

  it("is deterministic, so a replay builds the same keys and content", () => {
    expect(paymentRefEntries(order(), NOW, "test")).toEqual(
      paymentRefEntries(order(), NOW, "test")
    )
  })

  it("decides test or live from the configured key, never from the provider id", () => {
    expect(stripeKeyMode(TEST_ENV)).toBe("test")
    expect(stripeKeyMode({ STRIPE_API_KEY: " rk_test_x " })).toBe("test")
    expect(stripeKeyMode({})).toBe("unconfigured")
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: "  " })).toBe("unconfigured")
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: "sk_live_x" })).toBe("live")
    // Any live key wins, even next to a test key.
    expect(stripeKeyMode({ ...TEST_ENV, STRIPE_SECRET_KEY: "sk_live_x" })).toBe(
      "live"
    )
    expect(stripeKeyMode({ STRIPE_SECRET_KEY: "garbage" })).toBe("live")
    expect(isStripeProvider("pp_stripe_stripe")).toBe(true)
    expect(isStripeProvider("pp_system_default")).toBe(false)
    expect(isStripeProvider(undefined)).toBe(false)
  })

  it("never labels Stripe money test with a live or missing key: it is skipped", () => {
    for (const [mode, reason] of [
      ["live", "stripe_live_mode"],
      ["unconfigured", "stripe_not_configured"],
    ] as const) {
      const r = paymentRefEntries(order(), NOW, mode)
      expect(r.entries).toEqual([])
      expect(r.skipped).toEqual(
        ["capt_1", "capt_2", "ref_1"].map((ref) => ({ ref, reason }))
      )
    }
  })

  it("other providers use source medusa whatever the Stripe key", () => {
    const sys = order({
      payment_collections: [
        {
          payments: [
            {
              id: "pay_s",
              currency_code: "eur",
              provider_id: "pp_system_default",
              captures: [{ id: "capt_s", amount: 1 }],
            },
          ],
        },
      ],
    })
    for (const mode of ["test", "live", "unconfigured"] as const)
      expect(
        paymentRefEntries(sys, NOW, mode).entries.map((e) => e.source)
      ).toEqual(["medusa"])
  })

  it("skips orders without a store and rows it cannot convert exactly", () => {
    expect(
      paymentRefEntries(order({ sales_channel_id: null }), NOW, "test")
    ).toEqual({
      entries: [],
      skipped: [{ ref: "order_1", reason: "no_store" }],
    })
    const bad = order({
      payment_collections: [
        {
          payments: [
            {
              id: "pay_2",
              currency_code: "eur",
              captures: [
                { id: "capt_x", amount: "1.234" },
                { id: null, amount: 1 },
                { id: "capt_0", amount: 0 },
              ],
              refunds: null,
            },
            {
              id: "pay_3",
              currency_code: "euro",
              captures: [{ id: "capt_y", amount: 1 }],
            },
            null,
          ],
        },
        null,
      ],
    })
    const r = paymentRefEntries(bad, NOW, "test")
    expect(r.entries).toEqual([])
    expect(r.skipped).toEqual([
      { ref: "capt_x", reason: "unconvertible_amount" },
      { ref: "pay_2", reason: "missing_id" },
      { ref: "capt_0", reason: "unconvertible_amount" },
      { ref: "capt_y", reason: "invalid_currency" },
    ])
  })
})

describe("supplierCostEntry", () => {
  const so = {
    id: "supord_1",
    order_id: "order_1",
    store_id: "sc_a",
    status: "accepted",
    connector_kind: "simulation",
    currency: "eur",
    confirmed_cost_minor: 1400,
  }
  it("records the confirmed cost as money out, keyed per supplier order", () => {
    const r = supplierCostEntry(so, NOW)
    expect(r).toEqual({
      entry: {
        store_id: "sc_a",
        order_id: "order_1",
        supplier_order_id: "supord_1",
        kind: "supplier_cost",
        amount_minor: -1400,
        currency: "eur",
        status: "confirmed",
        source: "simulation",
        source_ref: "supord_1",
        idempotency_key: supplierCostKey("sc_a", "supord_1"),
        occurred_at: NOW,
        recorded_by: "ac_ledger_producer",
      },
    })
    const live = supplierCostEntry(
      { ...so, connector_kind: "live", status: "shipped" },
      NOW
    )
    expect("entry" in live && live.entry.source).toBe("supplier")
    const zero = supplierCostEntry({ ...so, confirmed_cost_minor: 0 }, NOW)
    expect("entry" in zero && Object.is(zero.entry.amount_minor, 0)).toBe(true)
  })
  it("writes nothing without acceptance or a confirmed cost", () => {
    expect(
      supplierCostEntry({ ...so, status: "submission_uncertain" }, NOW)
    ).toEqual({
      skipped: { ref: "supord_1", reason: "not_accepted" },
    })
    for (const c of [null, -1, 1.5])
      expect(
        supplierCostEntry({ ...so, confirmed_cost_minor: c }, NOW)
      ).toEqual({
        skipped: { ref: "supord_1", reason: "no_confirmed_cost" },
      })
  })
})

/**
 * An in-memory ledger with the real idempotency contract (sameEntry: same
 * content apart from occurred_at and recorded_by → existing, other → 409).
 */
const content = ({ occurred_at, recorded_by, ...rest }: EntryInput) =>
  JSON.stringify(rest)
function fakeLedger() {
  const rows = new Map<string, EntryInput>()
  return {
    rows,
    async record(e: EntryInput) {
      const have = rows.get(e.idempotency_key)
      if (have) {
        if (content(have) !== content(e))
          throw new FinanceError("idempotency_conflict", 409, "conflict")
        return { entry: { id: e.idempotency_key }, created: false }
      }
      rows.set(e.idempotency_key, e)
      return { entry: { id: e.idempotency_key }, created: true }
    },
  }
}

function container(deps: Record<string, unknown>) {
  const warnings: string[] = []
  const all: Record<string, unknown> = {
    logger: { warn: (m: string) => warnings.push(m) },
    ...deps,
  }
  return {
    warnings,
    resolve: (k: string) => {
      if (!(k in all)) throw new Error(`not registered: ${k}`)
      return all[k]
    },
  }
}

describe("producers in the app container", () => {
  it("records an order's references once; a repeat creates nothing", async () => {
    const ledger = fakeLedger()
    const graph = jest.fn(async ({ entity }: { entity: string }) =>
      entity === "order"
        ? { data: [order()] }
        : {
            data: [
              { id: "pay_1", payment_collection: { order: { id: "order_1" } } },
            ],
          }
    )
    const c = container({ query: { graph }, finance_ledger: ledger })
    const first = await recordOrderPaymentRefs(c, "order_1", "order.placed", {
      now: NOW,
      env: TEST_ENV,
    })
    expect(first.created).toHaveLength(3)
    const again = await recordPaymentRefs(c, "pay_1", "payment.refunded", {
      now: NOW,
      env: TEST_ENV,
    })
    expect(again.created).toEqual([])
    expect(again.existing).toHaveLength(3)
    expect(ledger.rows.size).toBe(3)
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "payment", filters: { id: "pay_1" } })
    )
  })

  it("logs a conflicting entry and the others still get recorded", async () => {
    const ledger = fakeLedger()
    ledger.rows.set(captureRefKey("sc_a", "capt_1"), { different: true } as any)
    const c = container({
      query: { graph: async () => ({ data: [order()] }) },
      finance_ledger: ledger,
    })
    const r = await recordOrderPaymentRefs(c, "order_1", "order.placed", {
      now: NOW,
      env: TEST_ENV,
    })
    expect(r.failed).toEqual([
      { key: captureRefKey("sc_a", "capt_1"), code: "idempotency_conflict" },
    ])
    expect(r.created).toHaveLength(2)
    expect(c.warnings.join("\n")).toContain("producer.record_failed")
    expect(c.warnings.join("\n")).not.toContain("1250")
  })

  it("a payment without an order records nothing", async () => {
    const ledger = fakeLedger()
    const c = container({
      query: {
        graph: async () => ({
          data: [{ id: "pay_9", payment_collection: null }],
        }),
      },
      finance_ledger: ledger,
    })
    const r = await recordPaymentRefs(c, "pay_9", "payment.captured")
    expect(r.skipped).toEqual([{ ref: "pay_9", reason: "no_order" }])
    expect(ledger.rows.size).toBe(0)
    const none = await recordOrderPaymentRefs(
      container({
        query: { graph: async () => ({ data: [] }) },
        finance_ledger: ledger,
      }),
      "order_x",
      "order.placed"
    )
    expect(none.skipped).toEqual([{ ref: "order_x", reason: "no_order" }])
  })

  it("records supplier cost from the module's state, in the event's store, once", async () => {
    const ledger = fakeLedger()
    const get = jest.fn(async (id: string, store: string) => ({
      id,
      order_id: "order_1",
      store_id: store,
      status: "accepted",
      connector_kind: "live",
      currency: "eur",
      confirmed_cost_minor: 900,
    }))
    const c = container({
      supplier_order: { getSupplierOrder: get },
      finance_ledger: ledger,
    })
    const input = {
      supplier_order_id: "supord_1",
      store_id: "sc_a",
      occurred_at: "2026-12-10T09:00:00Z",
    }
    const a = await recordSupplierCost(c, input, "ac.supplier_order.accepted", {
      now: NOW,
      env: TEST_ENV,
    })
    const b = await recordSupplierCost(c, input, "ac.supplier_order.accepted", {
      now: NOW,
      env: TEST_ENV,
    })
    expect(get).toHaveBeenCalledWith("supord_1", "sc_a")
    expect(a.created).toEqual([supplierCostKey("sc_a", "supord_1")])
    expect(b.existing).toEqual(a.created)
    expect(ledger.rows.get(a.created[0])).toMatchObject({
      amount_minor: -900,
      source: "supplier",
      occurred_at: new Date("2026-12-10T09:00:00Z"),
    })
    const bad = await recordSupplierCost(
      c,
      { ...input, occurred_at: "not a date" },
      "t",
      { now: NOW }
    )
    expect(bad.existing).toHaveLength(1)
  })

  it("skips a supplier order without a confirmed cost and says why", async () => {
    const ledger = fakeLedger()
    const c = container({
      supplier_order: {
        getSupplierOrder: async () => ({
          id: "supord_2",
          order_id: "order_1",
          store_id: "sc_a",
          status: "accepted",
          connector_kind: "live",
          currency: "eur",
          confirmed_cost_minor: null,
        }),
      },
      finance_ledger: ledger,
    })
    const r = await recordSupplierCost(
      c,
      { supplier_order_id: "supord_2", store_id: "sc_a" },
      "t",
      { now: NOW, env: TEST_ENV }
    )
    expect(r.skipped).toEqual([
      { ref: "supord_2", reason: "no_confirmed_cost" },
    ])
    expect(ledger.rows.size).toBe(0)
    expect(c.warnings.join("\n")).toContain("no_confirmed_cost")
  })
})

describe("reconciliation source for accepted supplier orders", () => {
  const reads = {
    listScoped: jest.fn(async () => ({
      supplier_orders: [
        { id: "supord_b", status: "shipped", currency: "eur" },
        { id: "supord_a", status: "accepted", currency: "usd" },
        { id: "supord_c", status: "rejected", currency: "eur" },
        { id: "supord_d", status: "submission_uncertain", currency: "eur" },
      ],
      count: 4,
    })),
  }
  it("keeps supplier orders at or after acceptance, sorted", async () => {
    expect(await acceptedSupplierOrders(reads, "sc_a", "order_1")).toEqual([
      { supplier_order_id: "supord_a", currency: "usd" },
      { supplier_order_id: "supord_b", currency: "eur" },
    ])
    expect(reads.listScoped).toHaveBeenCalledWith(
      { store_id: "sc_a", order_id: "order_1" },
      { limit: 100 }
    )
  })
  it("collectReconInput passes them per order of the store when a reader is given", async () => {
    const query = {
      graph: async ({ fields }: { fields: string[] }) => ({
        data:
          fields.length === 1
            ? [{ id: "order_1" }]
            : [
                {
                  id: "order_1",
                  sales_channel_id: "sc_a",
                  currency_code: "eur",
                },
              ],
      }),
    }
    const ledger = {
      orderIdsInPeriod: async () => [],
      listEntries: async () => ({ count: 0 }),
    }
    const input = {
      store_id: "sc_a",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
      requested_by: "user_1",
    }
    const [withReader] = await collectReconInput(
      query,
      ledger,
      input,
      10,
      reads
    )
    expect(withReader.supplier_orders).toHaveLength(2)
    const [without] = await collectReconInput(query, ledger, input, 10)
    expect(without.supplier_orders).toBeNull()
  })
  it("reports the check as not run for an order with more supplier orders than one page", async () => {
    const many = {
      listScoped: async () => ({
        supplier_orders: [
          { id: "supord_a", status: "accepted", currency: "eur" },
        ],
        count: 101,
      }),
    }
    expect(await acceptedSupplierOrders(many, "sc_a", "order_1")).toBeNull()
  })
  it("recon runs without the supplier_order module (check not run)", () => {
    expect(
      supplierOrderReads({
        resolve: () => {
          throw new Error("not registered")
        },
      })
    ).toBeNull()
    const mod = { listScoped: jest.fn() }
    expect(supplierOrderReads({ resolve: () => mod })).toBe(mod)
  })
})

describe("read failures never throw out of a producer", () => {
  const boom = () => {
    throw Object.assign(new Error("db down"), { code: "ECONNREFUSED" })
  }
  it("order and payment reads", async () => {
    const c = container({
      query: { graph: boom },
      finance_ledger: fakeLedger(),
    })
    expect(
      (await recordOrderPaymentRefs(c, "order_1", "order.placed")).skipped
    ).toEqual([{ ref: "order_1", reason: "read_failed" }])
    expect(
      (await recordPaymentRefs(c, "pay_1", "payment.captured")).skipped
    ).toEqual([{ ref: "pay_1", reason: "read_failed" }])
    const log = c.warnings.join("\n")
    expect(log).toContain("producer.read_failed")
    expect(log).toContain("code=ECONNREFUSED")
    expect(log).not.toContain("producer.skipped")
  })
  it("a supplier order of another store (not found) is a read failure", async () => {
    const c = container({
      supplier_order: {
        getSupplierOrder: async () => {
          throw { type: "not_found" }
        },
      },
      finance_ledger: fakeLedger(),
    })
    const r = await recordSupplierCost(
      c,
      { supplier_order_id: "supord_1", store_id: "sc_b" },
      "t"
    )
    expect(r.skipped).toEqual([{ ref: "supord_1", reason: "read_failed" }])
    expect(c.warnings.join("\n")).toContain("code=not_found")
  })
  it("unknown errors and a missing logger", async () => {
    const c = {
      resolve: (k: string) => {
        if (k === "query")
          return {
            graph: async () => {
              throw null
            },
          }
        throw new Error("no logger")
      },
    }
    expect((await recordOrderPaymentRefs(c, "order_1", "t")).skipped).toEqual([
      { ref: "order_1", reason: "read_failed" },
    ])
    const f = fakeLedger()
    f.record = async () => {
      throw new Error("plain")
    }
    const c2 = container({
      query: { graph: async () => ({ data: [order()] }) },
      finance_ledger: f,
    })
    const r = await recordOrderPaymentRefs(c2, "order_1", "t", {
      env: TEST_ENV,
    })
    expect(r.failed.map((x) => x.code)).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ])
  })
})

describe("backfill", () => {
  const so = (id: string, status: string, cost: number | null) => ({
    id,
    order_id: "order_1",
    store_id: "sc_a",
    status,
    connector_kind: "live",
    currency: "eur",
    confirmed_cost_minor: cost,
  })
  function setup(orders: any[], supplier: any) {
    const ledger = fakeLedger()
    const graph = jest.fn(async ({ entity, filters }: any) =>
      entity === "order" && filters.created_at
        ? { data: orders }
        : { data: [order({ id: filters.id })] }
    )
    const deps: Record<string, unknown> = {
      query: { graph },
      finance_ledger: ledger,
    }
    if (supplier) deps.supplier_order = supplier
    return { ledger, graph, c: container(deps) }
  }
  const supplier = {
    listScoped: async () => ({
      supplier_orders: [
        so("supord_1", "accepted", 700),
        so("supord_2", "accepted", null),
        so("supord_3", "rejected", 100),
      ],
      count: 3,
    }),
    getSupplierOrder: async (id: string) =>
      so(id, "accepted", id === "supord_1" ? 700 : null),
  }

  it("replays payment refs and accepted supplier costs; a second run creates nothing", async () => {
    const { ledger, graph, c } = setup(
      [{ id: "order_1", sales_channel_id: "sc_a" }],
      supplier
    )
    const since = new Date("2026-12-04T00:00:00Z")
    const first = await backfillLedgerRefs(
      c,
      { since },
      { now: NOW, env: TEST_ENV }
    )
    expect(first).toEqual({
      orders: 1,
      created: 4,
      existing: 0,
      failed: 0,
      skipped: 0,
    })
    expect([...ledger.rows.keys()]).toContain(
      supplierCostKey("sc_a", "supord_1")
    )
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: { created_at: { $gte: since.toISOString() } },
        pagination: { take: BACKFILL_MAX_ORDERS + 1 },
      })
    )
    const second = await backfillLedgerRefs(
      c,
      { since },
      { now: NOW, env: TEST_ENV }
    )
    expect(second).toMatchObject({ created: 0, existing: 4 })
  })

  it("is capped, skips orders without a store and works without the supplier module", async () => {
    const many = Array.from({ length: BACKFILL_MAX_ORDERS + 1 }, (_, i) => ({
      id: `order_${i}`,
      sales_channel_id: i === 0 ? null : "sc_a",
    }))
    const { c } = setup(many, null)
    const r = await backfillLedgerRefs(
      c,
      { since: NOW },
      { now: NOW, env: TEST_ENV }
    )
    expect(r.orders).toBe(BACKFILL_MAX_ORDERS)
    expect(c.warnings.join("\n")).toContain("backfill.capped")
  })

  it("a failing supplier list is counted and logged, the run goes on", async () => {
    const { c } = setup([{ id: "order_1", sales_channel_id: "sc_a" }], {
      listScoped: async () => {
        throw { code: "boom" }
      },
    })
    const r = await backfillLedgerRefs(c, { since: NOW }, { env: TEST_ENV })
    expect(r).toMatchObject({ orders: 1, created: 3, skipped: 1 })
    expect(c.warnings.join("\n")).toContain("code=boom")
  })
})
