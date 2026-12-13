import { FinanceError } from "../../../lib/finance/errors"
import type { EntryInput } from "../../../lib/finance/entries"
import { orderDisputeState } from "../../../lib/disputes/dispute"
import { RecordingExceptionPort } from "../../../lib/ops/exception-port"
import {
  disputeHttpStatus,
  handleDisputeEvent,
  type DisputeDeps,
} from "../handle"

/** B139-01: dispute webhook handling with an in-memory ledger (idempotent per key, like the real one). */

const NOW = new Date("2026-12-13T00:00:00Z")
const FUTURE = Math.floor(NOW.getTime() / 1000) + 7 * 86400
const PAST = Math.floor(NOW.getTime() / 1000) - 86400

type Over = Record<string, unknown>
const dispute = (over: Over = {}) => ({
  id: "dp_1",
  object: "dispute",
  amount: 5000,
  currency: "eur",
  charge: "ch_1",
  payment_intent: "pi_1",
  status: "needs_response",
  reason: "fraudulent",
  livemode: false,
  created: Math.floor(NOW.getTime() / 1000) - 60,
  evidence_details: { due_by: FUTURE, has_evidence: false },
  balance_transactions: [
    { amount: -5000, fee: 1500, reporting_category: "dispute" },
  ],
  ...over,
})
const ev = (type: string, d: Over = {}, id = "evt_1") => ({
  id,
  type,
  created: Math.floor(NOW.getTime() / 1000),
  livemode: false,
  data: { object: dispute(d) },
})

function setup(
  order: { order_id: string; store_id: string } | null = {
    order_id: "order_1",
    store_id: "sc_a",
  }
) {
  const byKey = new Map<string, any>()
  const entries: any[] = []
  const exceptions = new RecordingExceptionPort()
  const closed = new Set<string>()
  let n = 0
  const deps: DisputeDeps = {
    findOrder: async () => order,
    ledger: {
      async record(i: EntryInput) {
        const prev = byKey.get(i.idempotency_key)
        if (prev) {
          if (prev.amount_minor !== i.amount_minor)
            throw new FinanceError("idempotency_conflict", 409, "conflict")
          return { entry: prev, created: false }
        }
        const e = { ...i, id: `fe_${++n}`, corrects_entry_id: null }
        byKey.set(i.idempotency_key, e)
        entries.push(e)
        return { entry: e, created: true }
      },
      async chargebackEntriesForOrders() {
        return entries.filter((e) => e.kind.startsWith("chargeback"))
      },
    },
    exceptions,
    closed: {
      isClosed: async (id) => closed.has(id),
      markClosed: async (id) => void closed.add(id),
    },
    now: () => NOW,
    log: () => undefined,
  }
  return { deps, entries, exceptions, closed }
}

const kinds = (s: ReturnType<typeof setup>) =>
  s.entries.map((e) => `${e.kind}:${e.amount_minor}`).sort()

describe("dispute webhooks", () => {
  it("created: chargeback + fee in the ledger, owner exception with the due date, order disputed, no refund", async () => {
    const s = setup()
    const out = await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    expect(out).toMatchObject({ handled: true, dispute_id: "dp_1" })
    expect(kinds(s)).toEqual(["chargeback:-5000", "payment_fee:-1500"])
    expect(s.exceptions.opened).toHaveLength(1)
    expect(s.exceptions.opened[0]).toMatchObject({
      kind: "risk_review",
      reason_code: "dispute_needs_response",
      order_id: "order_1",
      store_id: "sc_a",
    })
    expect(s.exceptions.opened[0].evidence.due_by).toBe(
      new Date(FUTURE * 1000).toISOString()
    )
    expect(orderDisputeState(s.entries).disputed).toBe(true)
  })

  it("replay and duplicate updates change nothing", async () => {
    const s = setup()
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    await handleDisputeEvent(ev("charge.dispute.updated", {}, "evt_2"), s.deps)
    expect(s.entries).toHaveLength(2)
    expect(s.exceptions.opened).toHaveLength(1)
  })

  it("closed won: reversal books the money back and the order is no longer disputed", async () => {
    const s = setup()
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    await handleDisputeEvent(
      ev("charge.dispute.closed", { status: "won" }, "evt_3"),
      s.deps
    )
    expect(kinds(s)).toEqual([
      "chargeback:-5000",
      "chargeback_reversal:5000",
      "payment_fee:-1500",
    ])
    expect(orderDisputeState(s.entries).disputed).toBe(false)
    expect(s.closed.has("dp_1")).toBe(true)
  })

  it("closed lost: the chargeback stands, a high owner exception opens, the order stays disputed", async () => {
    const s = setup()
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    await handleDisputeEvent(
      ev("charge.dispute.closed", { status: "lost" }, "evt_3"),
      s.deps
    )
    expect(s.exceptions.opened.map((e) => e.reason_code)).toEqual([
      "dispute_needs_response",
      "dispute_lost",
    ])
    expect(s.exceptions.opened[1].severity).toBe("high")
    expect(orderDisputeState(s.entries)).toMatchObject({
      disputed: true,
      outstanding_minor: 5000n,
    })
  })

  it("out of order: closed(won) before created books chargeback then reversal; the late created adds nothing and opens no work item", async () => {
    const s = setup()
    await handleDisputeEvent(
      ev("charge.dispute.closed", { status: "won" }, "evt_3"),
      s.deps
    )
    expect(kinds(s)).toEqual([
      "chargeback:-5000",
      "chargeback_reversal:5000",
      "payment_fee:-1500",
    ])
    await handleDisputeEvent(ev("charge.dispute.created", {}, "evt_1"), s.deps)
    await handleDisputeEvent(ev("charge.dispute.updated", {}, "evt_2"), s.deps)
    expect(s.entries).toHaveLength(3)
    expect(s.exceptions.opened).toHaveLength(0)
    expect(orderDisputeState(s.entries).disputed).toBe(false)
  })

  it("out of order: closed(lost) before a late created with a future due date opens no needs-response item", async () => {
    const s = setup()
    await handleDisputeEvent(
      ev("charge.dispute.closed", { status: "lost" }, "evt_3"),
      s.deps
    )
    await handleDisputeEvent(ev("charge.dispute.created", {}, "evt_1"), s.deps)
    expect(s.exceptions.opened.map((e) => e.reason_code)).toEqual([
      "dispute_lost",
    ])
    expect(s.entries).toHaveLength(2)
  })

  it("a past due date opens no needs-response item", async () => {
    const s = setup()
    await handleDisputeEvent(
      ev("charge.dispute.created", { evidence_details: { due_by: PAST } }),
      s.deps
    )
    expect(s.exceptions.opened).toHaveLength(0)
    expect(s.entries).toHaveLength(2)
  })

  it("an inquiry (warning_needs_response) moves no money and opens a medium item", async () => {
    const s = setup()
    await handleDisputeEvent(
      ev("charge.dispute.created", {
        status: "warning_needs_response",
        balance_transactions: [],
      }),
      s.deps
    )
    expect(s.entries).toHaveLength(0)
    expect(s.exceptions.opened[0]).toMatchObject({
      severity: "medium",
      reason_code: "dispute_inquiry_open",
    })
    expect(orderDisputeState(s.entries).disputed).toBe(false)
  })

  it("under_review books money but opens no response item", async () => {
    const s = setup()
    await handleDisputeEvent(
      ev("charge.dispute.updated", {
        status: "under_review",
        evidence_details: { due_by: FUTURE, has_evidence: true },
      }),
      s.deps
    )
    expect(s.entries).toHaveLength(2)
    expect(s.exceptions.opened).toHaveLength(0)
  })

  it("a changed amount under the same dispute never overwrites money: reconciliation exception", async () => {
    const s = setup()
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    const out = await handleDisputeEvent(
      ev("charge.dispute.updated", { amount: 6000 }, "evt_2"),
      s.deps
    )
    expect(out).toMatchObject({ handled: false, reason: "ledger_conflict" })
    expect(s.exceptions.opened[s.exceptions.opened.length - 1]).toMatchObject({
      kind: "reconciliation_discrepancy",
    })
    expect(s.entries[0].amount_minor).toBe(-5000)
  })

  it("unknown order, live mode and malformed objects are not booked", async () => {
    const none = setup(null)
    expect(
      await handleDisputeEvent(ev("charge.dispute.created"), none.deps)
    ).toMatchObject({ handled: false, reason: "order_unknown" })
    const s = setup()
    expect(
      await handleDisputeEvent(
        ev("charge.dispute.created", { livemode: true }),
        s.deps
      )
    ).toMatchObject({ reason: "livemode" })
    for (const bad of [
      { id: "x_1" },
      { amount: 0 },
      { amount: 1.5 },
      { status: "weird" },
      { payment_intent: null, charge: null },
      { currency: "EU" },
    ])
      expect(
        (await handleDisputeEvent(ev("charge.dispute.created", bad), s.deps))
          .handled
      ).toBe(false)
    expect(s.entries).toHaveLength(0)
    expect(s.exceptions.opened).toHaveLength(0)
  })

  it("IR-W2-152 M1: a live dispute is never acked and dropped: 503 so Stripe redelivers, nothing booked", async () => {
    const s = setup()
    const out = await handleDisputeEvent(
      ev("charge.dispute.created", { livemode: true }),
      s.deps
    )
    expect(out).toMatchObject({ handled: false, reason: "livemode" })
    expect(disputeHttpStatus(out)).toBe(503)
    const outEvent = await handleDisputeEvent(
      { ...ev("charge.dispute.closed", { status: "lost" }), livemode: true },
      s.deps
    )
    expect(disputeHttpStatus(outEvent)).toBe(503)
    expect(s.entries).toHaveLength(0)
    // Final outcomes stay 200 (no endless redelivery).
    expect(
      disputeHttpStatus(
        await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
      )
    ).toBe(200)
    expect(
      disputeHttpStatus(
        await handleDisputeEvent(
          ev("charge.dispute.created", { id: "x_1" }),
          s.deps
        )
      )
    ).toBe(200)
    expect(
      disputeHttpStatus(
        await handleDisputeEvent(ev("charge.dispute.created"), setup(null).deps)
      )
    ).toBe(200)
  })

  it("a ledger outage throws so the webhook answers 5xx and Stripe redelivers", async () => {
    const s = setup()
    s.deps.ledger.record = async () => {
      throw new Error("db down")
    }
    await expect(
      handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    ).rejects.toThrow("db down")
  })

  it("never refunds: the handler has no refund dependency and writes only chargeback kinds", async () => {
    const s = setup()
    await handleDisputeEvent(ev("charge.dispute.created"), s.deps)
    await handleDisputeEvent(
      ev("charge.dispute.closed", { status: "lost" }, "evt_3"),
      s.deps
    )
    expect(
      s.entries.every((e) =>
        ["chargeback", "payment_fee", "chargeback_reversal"].includes(e.kind)
      )
    ).toBe(true)
  })
})
