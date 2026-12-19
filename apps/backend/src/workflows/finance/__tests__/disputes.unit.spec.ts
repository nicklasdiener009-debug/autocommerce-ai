import type Stripe from "stripe"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { FinanceError } from "../../../lib/finance"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../../lib/ops/exception-port"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { mapDisputeEvent } from "../../../modules/stripe-checkout/webhook"
import {
  chargebackKey,
  chargebackReversalKey,
  disputeEntries,
  orderDisputeState,
  recordStripeDispute,
} from "../disputes"

const ORDER = { order_id: "order_1", store_id: "sc_store_a" }

const dispute = (type: string, obj: Record<string, unknown> = {}) => {
  const m = mapDisputeEvent({
    id: "evt_1",
    type,
    livemode: false,
    created: 1765100000,
    data: {
      object: {
        id: "dp_test_1",
        object: "dispute",
        amount: 2590,
        currency: "eur",
        charge: "ch_test_1",
        payment_intent: "pi_test_1",
        status: "needs_response",
        reason: "fraudulent",
        livemode: false,
        created: 1765000000,
        ...obj,
      },
    },
  } as unknown as Stripe.Event)
  if (m.action !== "dispute") throw new Error(m.reason)
  return m
}

/** Ledger fake with the real service's idempotency rule (same key, other content: 409). */
class FakeLedger {
  rows = new Map<string, any>()
  failNext: unknown = null
  async record(e: any) {
    if (this.failNext) {
      const err = this.failNext
      this.failNext = null
      throw err
    }
    const prev = this.rows.get(e.idempotency_key)
    // like sameEntry(): occurred_at, recorded_by and the key are not compared
    const same = ({ id: _id, occurred_at: _o, recorded_by: _r, ...a }: any) =>
      JSON.stringify(a)
    if (prev) {
      if (same(prev) !== same(e))
        throw new FinanceError("idempotency_conflict", 409, "conflict")
      return { entry: { id: prev.id }, created: false }
    }
    const row = { ...e, id: `fe_${this.rows.size + 1}` }
    this.rows.set(e.idempotency_key, row)
    return { entry: { id: row.id }, created: true }
  }
}

function container(opts: { paymentRows?: any[]; links?: any[] } = {}) {
  const ledger = new FakeLedger()
  const port = new RecordingExceptionPort()
  const logs: string[] = []
  const sql: unknown[][] = []
  const map: Record<string, unknown> = {
    [ContainerRegistrationKeys.PG_CONNECTION]: {
      raw: async (_q: string, b: unknown[]) => {
        sql.push(b)
        return { rows: opts.paymentRows ?? [{ payment_collection_id: "pc_1" }] }
      },
    },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (c: any) =>
        c.entity === "order_payment_collection"
          ? { data: opts.links ?? [{ order_id: ORDER.order_id }] }
          : {
              data: [{ id: ORDER.order_id, sales_channel_id: ORDER.store_id }],
            },
    },
    [ContainerRegistrationKeys.LOGGER]: {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(`ERROR ${m}`),
    },
    [FINANCE_LEDGER_MODULE]: ledger,
    [EXCEPTION_PORT_KEY]: port,
  }
  return {
    c: { resolve: (k: string) => map[k] },
    ledger,
    port,
    logs,
    sql,
  }
}

describe("disputeEntries (B157-02)", () => {
  it("created: one confirmed chargeback, money out, keyed by dispute id", () => {
    expect(disputeEntries(dispute("charge.dispute.created"), ORDER)).toEqual([
      {
        store_id: "sc_store_a",
        order_id: "order_1",
        kind: "chargeback",
        amount_minor: -2590,
        currency: "eur",
        status: "confirmed",
        source: "stripe_test",
        source_ref: "dp_test_1",
        idempotency_key: "sc_store_a:chargeback:dp_test_1:v1",
        occurred_at: new Date(1765000000 * 1000),
        recorded_by: "ac_stripe_dispute_webhook",
      },
    ])
  })

  it("closed won: the same chargeback plus a reversal, money back in", () => {
    const e = disputeEntries(
      dispute("charge.dispute.closed", { status: "won" }),
      ORDER
    )
    expect(e.map((x) => [x.kind, x.amount_minor, x.idempotency_key])).toEqual([
      ["chargeback", -2590, chargebackKey("sc_store_a", "dp_test_1")],
      [
        "chargeback_reversal",
        2590,
        chargebackReversalKey("sc_store_a", "dp_test_1"),
      ],
    ])
    expect(e[0]).toEqual(
      disputeEntries(dispute("charge.dispute.created"), ORDER)[0]
    )
  })

  it("closed lost: only the chargeback (already booked on created)", () => {
    expect(
      disputeEntries(
        dispute("charge.dispute.closed", { status: "lost" }),
        ORDER
      ).map((x) => x.kind)
    ).toEqual(["chargeback"])
  })

  it.each(["warning_needs_response", "warning_closed", "prevented"])(
    "%s books nothing",
    (status) => {
      const type =
        status === "warning_needs_response"
          ? "charge.dispute.created"
          : "charge.dispute.closed"
      expect(disputeEntries(dispute(type, { status }), ORDER)).toEqual([])
    }
  )
})

describe("recordStripeDispute (B157-02)", () => {
  it("created: books the chargeback and opens one high exception, no refund", async () => {
    const t = container()
    const r = await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    expect(r).toMatchObject({
      status: "recorded",
      order_id: "order_1",
      created: ["sc_store_a:chargeback:dp_test_1:v1"],
      existing: [],
      exception: { created: true },
    })
    expect(t.sql).toEqual([["pi_test_1", "pp_stripe-checkout_stripe-checkout"]])
    expect(t.port.opened).toHaveLength(1)
    expect(t.port.opened[0]).toMatchObject({
      kind: "payment_uncertain",
      severity: "high",
      store_id: "sc_store_a",
      order_id: "order_1",
      subject_type: "stripe_dispute",
      subject_id: "dp_test_1",
      dedupe_key: "stripe_dispute_opened:dp_test_1",
      evidence: { ledger_entry_id: "fe_1", amount_minor: 2590 },
    })
  })

  it("replay of created books nothing new and keeps one exception", async () => {
    const t = container()
    const d = dispute("charge.dispute.created")
    await recordStripeDispute(t.c, d)
    const r = await recordStripeDispute(t.c, d)
    expect(r).toMatchObject({
      created: [],
      existing: ["sc_store_a:chargeback:dp_test_1:v1"],
      exception: { created: false },
    })
    expect(t.ledger.rows.size).toBe(1)
    expect(t.port.opened).toHaveLength(1)
  })

  it("created then closed won: chargeback once, reversal once, replays idempotent", async () => {
    const t = container()
    await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    const won = dispute("charge.dispute.closed", { status: "won" })
    const r = await recordStripeDispute(t.c, won)
    expect(r).toMatchObject({
      created: ["sc_store_a:chargeback_reversal:dp_test_1:v1"],
      existing: ["sc_store_a:chargeback:dp_test_1:v1"],
      exception: null,
    })
    await recordStripeDispute(t.c, won)
    const sum = [...t.ledger.rows.values()].reduce(
      (a, e) => a + e.amount_minor,
      0
    )
    expect(t.ledger.rows.size).toBe(2)
    expect(sum).toBe(0)
  })

  it("closed won without a created event still books the pair", async () => {
    const t = container()
    await recordStripeDispute(
      t.c,
      dispute("charge.dispute.closed", { status: "won" })
    )
    expect([...t.ledger.rows.values()].map((e) => e.kind)).toEqual([
      "chargeback",
      "chargeback_reversal",
    ])
  })

  it("closed with a changed amount keeps the first chargeback and opens a finance exception", async () => {
    const t = container()
    await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    const closed = dispute("charge.dispute.closed", {
      status: "lost",
      amount: 1000,
    })
    const r = await recordStripeDispute(t.c, closed)
    expect(r).toMatchObject({
      created: [],
      existing: [],
      conflicts: ["sc_store_a:chargeback:dp_test_1:v1"],
    })
    expect(
      t.ledger.rows.get("sc_store_a:chargeback:dp_test_1:v1").amount_minor
    ).toBe(-2590)
    expect(t.logs.some((l) => l.includes("dispute.amount_conflict"))).toBe(true)
    expect(t.port.opened.map((x) => x.dedupe_key)).toEqual([
      "stripe_dispute_opened:dp_test_1",
      "stripe_dispute_amount_conflict:dp_test_1",
    ])
    // a replay does not loop or add anything
    await recordStripeDispute(t.c, closed)
    expect(t.ledger.rows.size).toBe(1)
    expect(t.port.opened).toHaveLength(2)
  })

  it("inquiry -> funds_withdrawn -> closed lost: one chargeback, booked when the money moved", async () => {
    const t = container()
    await recordStripeDispute(
      t.c,
      dispute("charge.dispute.created", { status: "warning_needs_response" })
    )
    expect(t.ledger.rows.size).toBe(0)
    const w = await recordStripeDispute(
      t.c,
      dispute("charge.dispute.funds_withdrawn", { status: "needs_response" })
    )
    expect(w).toMatchObject({
      created: ["sc_store_a:chargeback:dp_test_1:v1"],
      exception: { created: false },
    })
    const lost = await recordStripeDispute(
      t.c,
      dispute("charge.dispute.closed", { status: "lost" })
    )
    expect(lost).toMatchObject({
      created: [],
      existing: ["sc_store_a:chargeback:dp_test_1:v1"],
      exception: null,
    })
    expect([...t.ledger.rows.values()].map((e) => e.amount_minor)).toEqual([
      -2590,
    ])
    expect(t.port.opened).toHaveLength(1)
  })

  it("funds_withdrawn without a created event opens the dispute exception", async () => {
    const t = container()
    await recordStripeDispute(t.c, dispute("charge.dispute.funds_withdrawn"))
    expect(t.port.opened.map((x) => x.reason_code)).toEqual([
      "stripe_dispute_opened",
    ])
  })

  it("funds_reinstated then closed won: one reversal, net zero, replays add nothing", async () => {
    const t = container()
    await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    const rein = await recordStripeDispute(
      t.c,
      dispute("charge.dispute.funds_reinstated", { status: "under_review" })
    )
    expect(rein).toMatchObject({
      created: ["sc_store_a:chargeback_reversal:dp_test_1:v1"],
      existing: ["sc_store_a:chargeback:dp_test_1:v1"],
      exception: null,
    })
    for (let i = 0; i < 2; i++) {
      const won = await recordStripeDispute(
        t.c,
        dispute("charge.dispute.closed", { status: "won" })
      )
      expect(won).toMatchObject({ created: [], conflicts: [] })
    }
    const rows = [...t.ledger.rows.values()]
    expect(rows.map((e) => e.kind)).toEqual([
      "chargeback",
      "chargeback_reversal",
    ])
    expect(rows.reduce((a, e) => a + e.amount_minor, 0)).toBe(0)
  })

  it("an inquiry opens the exception but books no money", async () => {
    const t = container()
    const r = await recordStripeDispute(
      t.c,
      dispute("charge.dispute.created", { status: "warning_needs_response" })
    )
    expect(r).toMatchObject({ created: [], exception: { created: true } })
    expect(t.port.opened[0].evidence).toMatchObject({
      funds_withdrawn: false,
      ledger_entry_id: null,
    })
  })

  it.each([
    ["no payment", { paymentRows: [] }],
    [
      "two payments",
      {
        paymentRows: [
          { payment_collection_id: "pc_1" },
          { payment_collection_id: "pc_2" },
        ],
      },
    ],
    ["no linked order", { links: [] }],
  ])("%s: orphaned, nothing booked or opened", async (_n, opts) => {
    const t = container(opts)
    const r = await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    expect(r).toEqual({ status: "orphaned" })
    expect(t.ledger.rows.size).toBe(0)
    expect(t.port.opened).toHaveLength(0)
    expect(t.logs.some((l) => /^ERROR .*dispute\.orphaned/.test(l))).toBe(true)
  })

  it("a ledger failure throws (webhook answers 500, Stripe retries) and opens nothing", async () => {
    const t = container()
    t.ledger.failNext = new Error("db down")
    await expect(
      recordStripeDispute(t.c, dispute("charge.dispute.created"))
    ).rejects.toThrow("db down")
    expect(t.port.opened).toHaveLength(0)
    // the retry books it
    await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    expect(t.ledger.rows.size).toBe(1)
  })

  it("a failing exception port does not fail the booking", async () => {
    const t = container()
    t.port.open = async () => {
      throw Object.assign(new Error("x"), { code: "boom" })
    }
    const r = await recordStripeDispute(t.c, dispute("charge.dispute.created"))
    expect(r).toMatchObject({ status: "recorded", exception: null })
    expect(t.logs.some((l) => l.includes("dispute.exception_failed"))).toBe(
      true
    )
  })
})

describe("orderDisputeState (B139-01 refund guard on the B157-02 ledger, B163-04)", () => {
  const e = (over: Record<string, unknown>) =>
    ({
      id: "fe_1",
      kind: "chargeback",
      amount_minor: -1000,
      status: "confirmed",
      corrects_entry_id: null,
      ...over,
    }) as any

  it("no entries: not disputed", () => {
    expect(orderDisputeState([])).toEqual({ disputed: false, outstanding_minor: 0n })
  })
  it("a confirmed chargeback blocks with its amount", () => {
    expect(orderDisputeState([e({})])).toEqual({ disputed: true, outstanding_minor: 1000n })
  })
  it("a reversal of the full amount unblocks", () => {
    const s = orderDisputeState([
      e({}),
      e({ id: "fe_2", kind: "chargeback_reversal", amount_minor: 1000 }),
    ])
    expect(s.disputed).toBe(false)
  })
  it("an unconfirmed chargeback blocks (fail closed); other kinds are ignored", () => {
    expect(orderDisputeState([e({ status: "pending" })]).disputed).toBe(true)
    expect(orderDisputeState([e({ kind: "refund" })]).disputed).toBe(false)
  })
  it("a correction that cancels the chargeback unblocks", () => {
    const s = orderDisputeState([
      e({}),
      e({ id: "fe_c", kind: "correction", amount_minor: 1000, corrects_entry_id: "fe_1" }),
    ])
    expect(s.disputed).toBe(false)
  })
})
