import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { ORDER_OPS_MODULE } from "../../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../../modules/post-purchase"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { StripeRefundRefused } from "../../../modules/stripe-checkout/refund"
import {
  advanceReturn,
  applyStripeRefundEvent,
  assertSupplierSubmissionAllowed,
  cancelRefund,
  createRefund,
  createReturn,
  decideReturn,
  executeRefund,
  reconcileRefund,
  retryRefund,
  riskRulesFromEnv,
  screenOrderRisk,
} from "../flows"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  RISK_FACTS_KEY,
} from "../sources"
import { classifyLookup } from "../../../lib/post-purchase/refunds"

/**
 * AG-015-07: unit tests for the post-purchase orchestration with fakes.
 * The HTTP specs cover the happy paths; these pin the money, idempotency,
 * store-scope and fail-closed branches of workflows/post-purchase/flows.ts.
 */

const ADMIN = { type: "admin" as const, id: "user_admin1" }
const SYSTEM = { type: "system" as const, id: "job_test" }
const STORE = "sc_a"
const PAYMENT = {
  payment_id: "pay_1",
  provider_id: "pp_stripe-checkout_stripe-checkout",
  provider_payment_ref: "pi_123",
  currency: "eur",
  captured_minor: 5_000,
  provider_refunded_minor: 0,
}

const refundRow = (over: Record<string, unknown> = {}) => ({
  id: "ref_1",
  store_id: STORE,
  order_id: "order_1",
  return_request_id: null,
  payment_id: "pay_1",
  provider_id: PAYMENT.provider_id,
  provider_payment_ref: "pi_123",
  currency: "eur",
  amount_minor: 1_000,
  reason_code: "damaged",
  status: "awaiting_approval",
  idempotency_key: "k1",
  attempt: 0,
  attempt_state: null,
  transitions: [],
  governance_key: null,
  governance_confirmed_at: null,
  ledger_entry_id: null,
  provider_refund_id: null,
  succeeded_at: null,
  ...over,
})

const orderFacts = (over: Record<string, unknown> = {}) => ({
  order_id: "order_1",
  store_id: STORE,
  currency: "eur",
  status: "pending",
  canceled_at: null,
  market: "nl",
  delivered_at: null,
  lines: [{ order_line_id: "line_1", quantity: 2 }],
  payments: [PAYMENT],
  ...over,
})

const ALLOW = { decision: "allow", policy_version: "v1", approval_id: "a1" }

type Over = Record<string, unknown>
function setup(
  opts: {
    service?: Over
    governance?: Over | null
    exceptions?: Over | "throw" | null
    ledger?: Over | null
    executor?: Over
    facts?: unknown
    risk?: unknown
  } = {}
) {
  const service: Record<string, jest.Mock> = {
    getRefund: jest.fn(async () => refundRow()),
    claimGovernanceSeq: jest.fn(async () => 1),
    createRefundRequest: jest.fn(async (i: unknown) => i),
    submitRefundForApproval: jest.fn(async () => refundRow()),
    recordRefundGovernance: jest.fn(async () => refundRow()),
    beginRefundSubmission: jest.fn(async (i: any) =>
      refundRow({ status: "submitted", attempt: i.attempt })
    ),
    recordRefundOutcome: jest.fn(),
    markGovernanceConfirmed: jest.fn(async (i: any) => {
      // The module returns the stored row: keep the status the test set up.
      const cur = (await service.getRefund(
        i.refund_request_id,
        i.store_id
      )) as any
      return { ...cur, governance_confirmed_at: new Date() }
    }),
    // B134-09: no provider reversal so far (first booking keeps its key).
    countProviderReversals: jest.fn(async () => 0),
    markRefundBooked: jest.fn(async () =>
      refundRow({ ledger_entry_id: "le_1" })
    ),
    getReturn: jest.fn(),
    decideReturn: jest.fn(async () => ({ id: "ret_1" })),
    createReturnRequest: jest.fn(async (i: unknown) => i),
    advanceReturn: jest.fn(async () => ({ id: "ret_1" })),
    hasPendingRefund: jest.fn(async () => false),
    succeededRefundMinor: jest.fn(async () => 0),
    succeededRefundsForGate: jest.fn(async () => []),
    recordRiskAssessment: jest.fn(),
    linkRiskException: jest.fn(),
    ...(opts.service as Record<string, jest.Mock>),
  }
  const governance =
    opts.governance === null
      ? null
      : {
          authorize: jest.fn(async () => ALLOW),
          confirm: jest.fn(async () => undefined),
          isPaused: jest.fn(async () => false),
          getApproval: jest.fn(async () => ({
            decided_by: null,
            actor_id: null,
          })),
          ...opts.governance,
        }
  const exceptions = { open: jest.fn(async () => ({ id: "exc_1" })) }
  const ledger = { record: jest.fn(async () => ({ entry: { id: "le_1" } })) }
  const executor = {
    create: jest.fn(),
    lookup: jest.fn(),
    ...opts.executor,
  }
  const reg: Record<string, unknown> = {
    [POST_PURCHASE_MODULE]: service,
    [ORDER_PAYMENT_FACTS_KEY]: {
      read: jest.fn(async () =>
        opts.facts === undefined ? orderFacts() : opts.facts
      ),
    },
    [REFUND_EXECUTOR_KEY]: executor,
    [RISK_FACTS_KEY]: { read: jest.fn(async () => opts.risk ?? null) },
  }
  if (governance) reg[GOVERNANCE_PORT_KEY] = governance
  if (opts.exceptions !== null)
    reg[EXCEPTION_PORT_KEY] =
      opts.exceptions === "throw"
        ? {
            open: jest.fn(async () => {
              throw new Error("down")
            }),
          }
        : { ...exceptions, ...opts.exceptions }
  if (opts.ledger !== null)
    reg[FINANCE_LEDGER_MODULE] = { ...ledger, ...opts.ledger }
  const container = {
    resolve: (k: string) => {
      if (k in reg) return reg[k]
      // Order money lock (AG-015-12): a pass-through lock in unit tests.
      if (k === "locking")
        return { execute: async (_k: unknown, fn: () => unknown) => fn() }
      // Order lock keys look up the order's carts (AG-015-12b): none here.
      if (k === "query") return { graph: async () => ({ data: [] }) }
      throw new Error(`not registered: ${k}`)
    },
  }
  return {
    container,
    service,
    governance: governance as any,
    exceptions: (reg[EXCEPTION_PORT_KEY] ?? null) as any,
    ledger: reg[FINANCE_LEDGER_MODULE] as any,
    executor,
  }
}

const fail = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

const outcome = (over: Record<string, unknown> = {}) => ({
  refund: refundRow({ status: "submitted", attempt: 1, governance_key: "gk1" }),
  classified: { next: "submitted", attempt_state: "sent", code: "x" },
  applied: true,
  late_refund: false,
  ...over,
})

describe("createRefund", () => {
  const input = {
    store_id: STORE,
    order_id: "order_1",
    amount_minor: 1_000,
    currency: "eur",
    reason_code: "damaged" as const,
    idempotency_key: "k",
    actor: ADMIN,
  }

  it("refuses a non-EUR refund before reading the order or touching the module", async () => {
    const s = setup()
    const e = await fail(
      createRefund(s.container, { ...input, currency: "usd" })
    )
    expect(e).toMatchObject({ code: "currency_unsupported", status: 409 })
    expect(s.service.createRefundRequest).not.toHaveBeenCalled()
  })

  it("answers 404 for an order of another store and never creates a request", async () => {
    const s = setup({ facts: orderFacts({ store_id: "sc_b" }) })
    const e = await fail(createRefund(s.container, input))
    expect(e).toMatchObject({ code: "order_not_found", status: 404 })
    expect(s.service.createRefundRequest).not.toHaveBeenCalled()
  })

  it("refuses an order with no captured payment or with two (fail closed)", async () => {
    const none = setup({ facts: orderFacts({ payments: [] }) })
    expect(await fail(createRefund(none.container, input))).toMatchObject({
      code: "payment_not_captured",
    })
    const two = setup({
      facts: orderFacts({
        payments: [PAYMENT, { ...PAYMENT, payment_id: "pay_2" }],
      }),
    })
    expect(await fail(createRefund(two.container, input))).toMatchObject({
      code: "multiple_payments_unsupported",
    })
    expect(two.service.createRefundRequest).not.toHaveBeenCalled()
  })

  it("passes the captured payment facts and the caller's idempotency key to the module", async () => {
    const s = setup()
    await createRefund(s.container, input)
    expect(s.service.createRefundRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        payment: PAYMENT,
        amount_minor: 1_000,
        idempotency_key: "k",
      })
    )
  })
})

describe("createRefund: supplier-cancelled units (B125-07)", () => {
  // B170-09: ported to the one reader (listOrderLineStatuses +
  // supplierCancelledQuantities, B165-06); same scenarios as B125-07.
  const input = {
    store_id: STORE,
    order_id: "order_1",
    amount_minor: 1_000,
    currency: "eur",
    reason_code: "customer_return" as const,
    return_request_id: "ret_1",
    idempotency_key: "k",
    actor: ADMIN,
  }
  const withSupplier = (supplier: unknown) => {
    const s = setup({
      facts: orderFacts({
        lines: [
          { order_line_id: "ol_1", quantity: 2 },
          { order_line_id: "ol_2", quantity: 1 },
        ],
      }),
    })
    const base = s.container.resolve
    s.container.resolve = (k: string) =>
      k === SUPPLIER_ORDER_MODULE ? supplier : base(k)
    return s
  }
  const sent = (s: ReturnType<typeof setup>) =>
    (s.service.createRefundRequest as jest.Mock).mock.calls[0][0].return_value
      .cancelled

  it("passes the lines whose every supplier order is cancelled", async () => {
    const s = withSupplier({
      listOrderLineStatuses: jest.fn(async () => [
        { order_line_id: "ol_2", quantity: 1, status: "cancelled" },
        { order_line_id: "ol_1", quantity: 2, status: "accepted" },
      ]),
    })
    await createRefund(s.container, input)
    expect(sent(s)).toEqual([{ order_line_id: "ol_2", quantity: 1 }])
  })

  it("passes none when no supplier order is cancelled; a failed read refuses the refund", async () => {
    const quiet = withSupplier({
      listOrderLineStatuses: jest.fn(async () => [
        { order_line_id: "ol_1", quantity: 2, status: "accepted" },
      ]),
    })
    await createRefund(quiet.container, input)
    expect(sent(quiet)).toEqual([])
    // B170-09 rule pick (B165-06 over B125-07's "read fails -> none"): a
    // failed read never silently drops the shipping refund; it is refused
    // and can be retried.
    const down = withSupplier({
      listOrderLineStatuses: jest.fn(async () => {
        throw new Error("db down")
      }),
    })
    await expect(createRefund(down.container, input)).rejects.toMatchObject({
      code: "supplier_orders_unreadable",
      status: 503,
    })
    expect(down.service.createRefundRequest).not.toHaveBeenCalled()
    expect(down.exceptions.open).toHaveBeenCalledTimes(1)
  })
})

describe("B165-06 createRefund: supplier-cancelled lines go to the return cap", () => {
  const input = {
    store_id: STORE,
    order_id: "order_1",
    amount_minor: 1_000,
    currency: "eur",
    reason_code: "customer_return" as const,
    return_request_id: "pprtn_1",
    idempotency_key: "k",
    actor: ADMIN,
  }
  const withSupplier = (supplier: unknown) => {
    const s = setup()
    const container = {
      resolve: (k: string) =>
        k === SUPPLIER_ORDER_MODULE
          ? supplier
          : (s.container.resolve as (k: string) => unknown)(k),
    }
    return { ...s, container }
  }
  const passed = (s: { service: any }) =>
    s.service.createRefundRequest.mock.calls[0][0].return_value.cancelled

  it("passes cancelled units (not re-sourced, not parked) scoped to the order's store", async () => {
    const listOrderLineStatuses = jest.fn(async () => [
      { order_line_id: "line_1", quantity: 1, status: "cancelled" },
      {
        order_line_id: "line_2",
        quantity: 1,
        status: "cancellation_requested",
      },
    ])
    const s = withSupplier({ listOrderLineStatuses })
    await createRefund(s.container as never, input)
    expect(listOrderLineStatuses).toHaveBeenCalledWith("order_1", STORE)
    expect(passed(s)).toEqual([{ order_line_id: "line_1", quantity: 1 }])
  })

  it("no supplier-order module: no cancelled units (shipping waits for every return)", async () => {
    const s = setup()
    await createRefund(s.container, input)
    expect(passed(s)).toEqual([])
  })

  it("a supplier-order read error refuses the refund (never guessed)", async () => {
    const s = withSupplier({
      listOrderLineStatuses: async () => {
        throw new Error("db down")
      },
    })
    await expect(
      createRefund(s.container as never, input)
    ).rejects.toMatchObject({
      name: "PostPurchaseError",
      code: "supplier_orders_unreadable",
      status: 503,
    })
    expect(s.service.createRefundRequest).not.toHaveBeenCalled()
  })

  it("IR-W2-219 M1: a read error opens one retry-eligible refund_failed exception, deduped per order and return", async () => {
    const s = withSupplier({
      listOrderLineStatuses: async () => {
        throw Object.assign(new Error("db down"), { code: "db_error" })
      },
    })
    const expected = {
      kind: "refund_failed",
      severity: "high",
      store_id: STORE,
      order_id: "order_1",
      subject_type: "return_request",
      subject_id: "pprtn_1",
      dedupe_key: "refund_supplier_read:order_1:pprtn_1",
      reason_code: "supplier_orders_unreadable",
      evidence: { code: "db_error" },
      recommended_action: "retry_refund_when_supplier_orders_readable",
      retry_eligible: true,
      approval_required: false,
    }
    await expect(
      createRefund(s.container as never, input)
    ).rejects.toMatchObject({ code: "supplier_orders_unreadable" })
    expect(s.exceptions.open).toHaveBeenCalledTimes(1)
    expect(s.exceptions.open).toHaveBeenLastCalledWith(
      expect.objectContaining(expected)
    )
    // A second failing attempt reuses the same dedupe key (the port keeps
    // one open exception) and still persists nothing.
    await expect(
      createRefund(s.container as never, input)
    ).rejects.toMatchObject({ code: "supplier_orders_unreadable" })
    const keys = (s.exceptions.open as jest.Mock).mock.calls.map(
      (c) => c[0].dedupe_key
    )
    expect(keys).toEqual([expected.dedupe_key, expected.dedupe_key])
    expect(s.service.createRefundRequest).not.toHaveBeenCalled()
  })

  it("IR-W2-219 M1: once the read recovers the retry creates the refund once, with the caller's idempotency key", async () => {
    let up = false
    const listOrderLineStatuses = jest.fn(async () => {
      if (!up) throw new Error("db down")
      return [{ order_line_id: "line_1", quantity: 1, status: "cancelled" }]
    })
    const s = withSupplier({ listOrderLineStatuses })
    await expect(
      createRefund(s.container as never, input)
    ).rejects.toMatchObject({ code: "supplier_orders_unreadable" })
    expect(s.service.createRefundRequest).not.toHaveBeenCalled()
    up = true
    await createRefund(s.container as never, input)
    expect(s.service.createRefundRequest).toHaveBeenCalledTimes(1)
    const call = (s.service.createRefundRequest as jest.Mock).mock.calls[0][0]
    expect(call.idempotency_key).toBe("k")
    expect(call.return_value.cancelled).toEqual([
      { order_line_id: "line_1", quantity: 1 },
    ])
  })

  it("a refund without a return reads no supplier orders", async () => {
    const listOrderLineStatuses = jest.fn(async () => [])
    const s = withSupplier({ listOrderLineStatuses })
    await createRefund(s.container as never, {
      ...input,
      return_request_id: undefined,
      reason_code: "damaged",
    })
    expect(listOrderLineStatuses).not.toHaveBeenCalled()
  })
})

describe("executeRefund state and governance guards", () => {
  const base = { refund_request_id: "ref_1", store_id: STORE, actor: ADMIN }

  it("denies when governance throws: nothing is sent and the deny is recorded", async () => {
    const s = setup({
      governance: {
        authorize: jest.fn(async () => {
          throw new Error("down")
        }),
      },
    })
    const e = await fail(executeRefund(s.container, base))
    expect(e).toMatchObject({ code: "governance_denied", status: 403 })
    expect(s.service.recordRefundGovernance).toHaveBeenCalledWith(
      expect.objectContaining({
        authorization: expect.objectContaining({
          decision: "deny",
          reasons: ["governance_unavailable"],
        }),
      })
    )
    expect(s.service.beginRefundSubmission).not.toHaveBeenCalled()
    expect(s.executor.create).not.toHaveBeenCalled()
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "governance_denied",
        dedupe_key: "governance_denied:ref_1",
      })
    )
  })

  it("denies when no governance port is bound (DenyAll) and still opens no send", async () => {
    const s = setup({ governance: null })
    const e = await fail(executeRefund(s.container, base))
    expect(e.code).toBe("governance_denied")
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("require_approval answers approval_required and never sends", async () => {
    const s = setup({
      governance: {
        authorize: jest.fn(async () => ({
          decision: "require_approval",
          policy_version: "v1",
          reasons: ["level_3"],
          approval_request_id: "apr_1",
        })),
      },
    })
    const e = await fail(executeRefund(s.container, base))
    expect(e).toMatchObject({ code: "approval_required", status: 403 })
    expect(s.executor.create).not.toHaveBeenCalled()
    expect(s.exceptions.open).not.toHaveBeenCalled()
  })

  it("binds the exact order, amount, currency and a simulation effect into governance", async () => {
    const s = setup()
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "timeout" })
    await executeRefund(s.container, base)
    const call = s.governance.authorize.mock.calls[0][0]
    expect(call).toMatchObject({
      action: "refund.execute",
      effect_mode: "simulation",
      amount_minor: 1_000,
      currency: "eur",
      market: "nl",
      idempotency_key: expect.stringContaining("ref_1"),
    })
  })

  it("a failed refund needs retry=true and an admin; retry on any other state is refused", async () => {
    const failed = setup({
      service: {
        getRefund: jest.fn(async () =>
          refundRow({ status: "failed", attempt: 1 })
        ),
      },
    })
    expect(await fail(executeRefund(failed.container, base))).toMatchObject({
      code: "invalid_state",
    })
    expect(
      await fail(
        executeRefund(failed.container, { ...base, retry: true, actor: SYSTEM })
      )
    ).toMatchObject({ code: "admin_required", status: 403 })
    const plain = setup()
    expect(
      await fail(executeRefund(plain.container, { ...base, retry: true }))
    ).toMatchObject({ code: "invalid_state" })
    expect(plain.governance.authorize).not.toHaveBeenCalled()
  })

  it("refuses a terminal refund and a payment without a provider reference", async () => {
    const done = setup({
      service: {
        getRefund: jest.fn(async () => refundRow({ status: "succeeded" })),
      },
    })
    expect(await fail(executeRefund(done.container, base))).toMatchObject({
      code: "invalid_state",
    })
    const noref = setup({
      service: {
        getRefund: jest.fn(async () =>
          refundRow({ provider_payment_ref: null })
        ),
      },
    })
    expect(await fail(executeRefund(noref.container, base))).toMatchObject({
      code: "payment_ref_missing",
    })
    expect(noref.governance.authorize).not.toHaveBeenCalled()
  })

  it("answers 404 for a refund whose order belongs to another store", async () => {
    const s = setup({ facts: orderFacts({ store_id: "sc_b" }) })
    expect(await fail(executeRefund(s.container, base))).toMatchObject({
      code: "order_not_found",
    })
    expect(s.governance.authorize).not.toHaveBeenCalled()
  })
})

describe("executeRefund submission and outcome", () => {
  const base = { refund_request_id: "ref_1", store_id: STORE, actor: ADMIN }

  it("releases the reservation as failed when the submission is refused after an allow", async () => {
    const s = setup({
      service: {
        beginRefundSubmission: jest.fn(async () => {
          throw new Error("conflict")
        }),
      },
    })
    await fail(executeRefund(s.container, base))
    expect(s.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: expect.any(String) },
      { status: "failed" }
    )
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("keeps the reservation when a concurrent caller already owns this attempt's key", async () => {
    const s = setup()
    s.service.beginRefundSubmission.mockRejectedValue(new Error("conflict"))
    s.service.getRefund
      .mockResolvedValueOnce(refundRow())
      .mockImplementation(async () =>
        refundRow({
          governance_key:
            s.governance.authorize.mock.calls[0][0].idempotency_key,
        })
      )
    await fail(executeRefund(s.container, base))
    expect(s.governance.confirm).not.toHaveBeenCalled()
  })

  it("sends the Stripe refund with the attempt's key and the exact amount", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "timeout" })
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    await executeRefund(s.container, base)
    expect(s.executor.create).toHaveBeenCalledTimes(1)
    const [req, auth] = s.executor.create.mock.calls[0]
    expect(req).toMatchObject({
      payment_intent_id: "pi_123",
      amount_minor: 1_000,
      currency: "eur",
      attempt: 1,
    })
    expect(req.idempotency_key).toContain("ref_1")
    expect(auth).toMatchObject({ decision: "allow" })
  })

  it("records an executor crash as unknown and a StripeRefundRefused as rejected", async () => {
    const crash = setup()
    crash.executor.create.mockRejectedValue(new Error("boom"))
    crash.service.recordRefundOutcome.mockResolvedValue(outcome())
    await executeRefund(crash.container, base)
    expect(crash.service.recordRefundOutcome.mock.calls[0][0].answer).toEqual({
      source: "create",
      outcome: { kind: "unknown", code: "executor_error" },
    })
    const refused = setup()
    refused.executor.create.mockRejectedValue(
      new StripeRefundRefused("stripe_key_not_test")
    )
    refused.service.recordRefundOutcome.mockResolvedValue(outcome())
    await executeRefund(refused.container, base)
    expect(
      refused.service.recordRefundOutcome.mock.calls[0][0].answer.outcome.kind
    ).toBe("rejected")
  })

  it("an uncertain answer opens payment_uncertain and confirms nothing to governance", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "timeout" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        classified: {
          next: "submitted",
          attempt_state: "uncertain",
          code: "timeout",
        },
      })
    )
    await executeRefund(s.container, base)
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "payment_uncertain", severity: "high" })
    )
    expect(s.governance.confirm).not.toHaveBeenCalled()
    expect(s.ledger.record).not.toHaveBeenCalled()
  })

  it("a mismatch confirms uncertain (stays counted as spent) and opens a critical discrepancy", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        classified: {
          next: "submitted",
          attempt_state: "mismatch",
          code: "amount_mismatch",
        },
      })
    )
    await executeRefund(s.container, base)
    expect(s.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "gk1" },
      { status: "uncertain" }
    )
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "reconciliation_discrepancy",
        severity: "critical",
      })
    )
    expect(s.ledger.record).not.toHaveBeenCalled()
  })

  it("a late provider refund for an older attempt opens a critical exception and books nothing", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({ applied: false, late_refund: true })
    )
    await executeRefund(s.container, base)
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        reason_code: "late_provider_refund",
        severity: "critical",
      })
    )
    expect(s.ledger.record).not.toHaveBeenCalled()
    expect(s.governance.confirm).not.toHaveBeenCalled()
  })

  it("succeeded: confirms the exact amount and books a negative ledger entry once, simulation-labelled", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    const done = refundRow({
      status: "succeeded",
      attempt: 1,
      governance_key: "gk1",
      provider_refund_id: "re_1",
      succeeded_at: new Date("2026-12-01T00:00:00Z"),
    })
    s.service.getRefund
      // once for the order lock key (AG-015-12), once under the lock
      .mockResolvedValueOnce(refundRow())
      .mockResolvedValueOnce(refundRow())
      .mockResolvedValue(done)
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        refund: done,
        classified: {
          next: "succeeded",
          attempt_state: "succeeded",
          code: "ok",
        },
      })
    )
    await executeRefund(s.container, base)
    expect(s.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "gk1" },
      { status: "succeeded", amount_minor: 1_000 }
    )
    expect(s.ledger.record).toHaveBeenCalledTimes(1)
    expect(s.ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_minor: -1_000,
        currency: "eur",
        source: "stripe_test",
        kind: "customer_refund_ref",
        refund_request_id: "ref_1",
      })
    )
    expect(s.service.markRefundBooked).toHaveBeenCalledTimes(1)
  })

  it("a ledger failure never fails the refund; it stays unbooked for reconcile", async () => {
    const s = setup({
      ledger: {
        record: jest.fn(async () => {
          throw new Error("ledger down")
        }),
      },
    })
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        refund: refundRow({
          status: "succeeded",
          attempt: 1,
          governance_key: "gk1",
        }),
        classified: {
          next: "succeeded",
          attempt_state: "succeeded",
          code: "ok",
        },
      })
    )
    const r = await executeRefund(s.container, base)
    expect(r.refund.ledger_entry_id).toBeNull()
    expect(s.service.markRefundBooked).not.toHaveBeenCalled()
  })

  it("does not book again when the refund already carries a ledger entry", async () => {
    const s = setup()
    s.service.getRefund.mockResolvedValue(
      refundRow({
        status: "succeeded",
        governance_confirmed_at: new Date(),
        ledger_entry_id: "le_9",
      })
    )
    await reconcileRefund(s.container, {
      refund_request_id: "ref_1",
      store_id: STORE,
      actor: ADMIN,
    })
    expect(s.ledger.record).not.toHaveBeenCalled()
    expect(s.governance.confirm).not.toHaveBeenCalled()
  })
})

describe("IR-W2-131 M2: refund held while shipment_after_cancel is open", () => {
  const base = { refund_request_id: "ref_1", store_id: STORE, actor: ADMIN }
  const held = () => jest.fn(async () => [{ id: "exc_9" }])

  it("refuses with 409 refund_held and sends nothing while the exception is open", async () => {
    const listOpenForOrder = held()
    const s = setup({ exceptions: { listOpenForOrder } })
    const e = (await fail(executeRefund(s.container, base))) as any
    expect(e).toMatchObject({
      code: "refund_held",
      status: 409,
      details: { exception_id: "exc_9" },
    })
    expect(listOpenForOrder).toHaveBeenCalledWith("order_1", {
      kind: "cancellation_conflict",
      reason_code: "shipment_after_cancel",
    })
    expect(s.governance.authorize).not.toHaveBeenCalled()
    expect(s.service.submitRefundForApproval).not.toHaveBeenCalled()
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("also holds a retry of a failed refund", async () => {
    const s = setup({ exceptions: { listOpenForOrder: held() } })
    const e = await fail(retryRefund(s.container, base))
    expect(e).toMatchObject({ code: "refund_held", status: 409 })
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("sends once no such exception is open (resolved or dismissed)", async () => {
    const s = setup({
      exceptions: { listOpenForOrder: jest.fn(async () => []) },
    })
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "timeout" })
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    await executeRefund(s.container, base)
    expect(s.executor.create).toHaveBeenCalledTimes(1)
  })

  it("fails closed when the exception queue cannot be read", async () => {
    const listOpenForOrder = jest.fn(async () => {
      throw new Error("db down")
    })
    const s = setup({ exceptions: { listOpenForOrder } })
    await expect(executeRefund(s.container, base)).rejects.toThrow("db down")
    expect(s.executor.create).not.toHaveBeenCalled()
  })
})

describe("retry guard and reconcile", () => {
  const base = { refund_request_id: "ref_1", store_id: STORE, actor: ADMIN }
  const failedRow = refundRow({
    status: "failed",
    attempt: 1,
    governance_key: "gk1",
    governance_confirmed_at: new Date(),
  })

  it("blocks a retry when an earlier attempt's refund exists at Stripe, with a critical exception", async () => {
    const s = setup({ service: { getRefund: jest.fn(async () => failedRow) } })
    s.executor.lookup.mockResolvedValue({
      kind: "found",
      refund: {
        id: "re_1",
        status: "pending",
        amount_minor: 1_000,
        currency: "eur",
      },
    })
    const e = await fail(executeRefund(s.container, { ...base, retry: true }))
    expect(e).toMatchObject({ code: "earlier_attempt_found", status: 409 })
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "critical",
        reason_code: "earlier_attempt_refund_found",
      })
    )
    expect(s.governance.authorize).not.toHaveBeenCalled()
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("blocks a retry when the earlier attempt cannot be looked up", async () => {
    const s = setup({ service: { getRefund: jest.fn(async () => failedRow) } })
    s.executor.lookup.mockRejectedValue(new Error("network"))
    const e = await fail(executeRefund(s.container, { ...base, retry: true }))
    expect(e.code).toBe("earlier_attempt_unchecked")
    expect(s.executor.create).not.toHaveBeenCalled()
  })

  it("reconcile only asks Stripe (never sends) and records a crashed lookup as unknown", async () => {
    const s = setup({
      service: {
        getRefund: jest.fn(async () =>
          refundRow({ status: "submitted", attempt: 1, governance_key: "gk1" })
        ),
      },
    })
    s.executor.lookup.mockRejectedValue(new Error("network"))
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    await reconcileRefund(s.container, {
      refund_request_id: "ref_1",
      store_id: STORE,
      actor: SYSTEM,
    })
    expect(s.executor.create).not.toHaveBeenCalled()
    expect(
      s.service.recordRefundOutcome.mock.calls[0][0].answer.lookup
    ).toEqual({
      kind: "unknown",
      code: "executor_error",
    })
  })

  it("reconcile refuses a refund that is neither submitted nor final", async () => {
    const s = setup()
    expect(
      await fail(
        reconcileRefund(s.container, {
          refund_request_id: "ref_1",
          store_id: STORE,
          actor: ADMIN,
        })
      )
    ).toMatchObject({ code: "invalid_state" })
  })

  it("reconcile repeats a lost governance confirm and the missing ledger booking for a succeeded refund", async () => {
    const s = setup({
      service: {
        getRefund: jest.fn(async () =>
          refundRow({ status: "succeeded", governance_key: "gk1", attempt: 1 })
        ),
      },
    })
    await reconcileRefund(s.container, {
      refund_request_id: "ref_1",
      store_id: STORE,
      actor: ADMIN,
    })
    expect(s.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "gk1" },
      { status: "succeeded", amount_minor: 1_000 }
    )
    expect(s.ledger.record).toHaveBeenCalledTimes(1)
  })
})

describe("returns", () => {
  const ret = {
    id: "ret_1",
    store_id: STORE,
    order_id: "order_1",
    market: "nl",
    reason_code: "damaged",
    lines: [{ order_line_id: "line_1", quantity: 1 }],
    created_at: new Date("2026-12-01T00:00:00Z"),
  }
  const create = {
    store_id: STORE,
    order_id: "order_1",
    reason_code: "damaged" as const,
    idempotency_key: "k",
    actor: ADMIN,
  }

  it("refuses a line that is not in the order and a quantity above what was ordered", async () => {
    const s = setup()
    expect(
      await fail(
        createReturn(s.container, {
          ...create,
          lines: [{ order_line_id: "nope", quantity: 1 }],
        })
      )
    ).toMatchObject({ code: "line_not_in_order" })
    expect(
      await fail(
        createReturn(s.container, {
          ...create,
          lines: [{ order_line_id: "line_1", quantity: 3 }],
        })
      )
    ).toMatchObject({ code: "quantity_exceeds_order" })
    expect(
      await fail(
        createReturn(s.container, {
          ...create,
          lines: [{ order_line_id: "line_1", quantity: Number.NaN }],
        })
      )
    ).toMatchObject({ code: "quantity_exceeds_order" })
    expect(s.service.createReturnRequest).not.toHaveBeenCalled()
  })

  it("answers 404 for another store's order", async () => {
    const s = setup({ facts: orderFacts({ store_id: "sc_b" }) })
    expect(
      await fail(
        createReturn(s.container, {
          ...create,
          lines: [{ order_line_id: "line_1", quantity: 1 }],
        })
      )
    ).toMatchObject({ code: "order_not_found", status: 404 })
  })

  it("authorise fails closed: a governance error is a deny and the module is not called", async () => {
    const s = setup({
      governance: {
        authorize: jest.fn(async () => {
          throw new Error("down")
        }),
      },
    })
    s.service.getReturn.mockResolvedValue(ret)
    const e = await fail(
      decideReturn(s.container, {
        return_request_id: "ret_1",
        store_id: STORE,
        decision: "authorise",
        reason_code: "ok",
        actor: ADMIN,
      })
    )
    expect(e).toMatchObject({ code: "governance_denied", status: 403 })
    expect(s.service.decideReturn).not.toHaveBeenCalled()
  })

  it("authorise needing an approval is refused with the approval request; reject skips governance", async () => {
    const s = setup({
      governance: {
        authorize: jest.fn(async () => ({
          decision: "require_approval",
          policy_version: "v1",
          reasons: ["level_3"],
          approval_request_id: "apr_9",
        })),
      },
    })
    s.service.getReturn.mockResolvedValue(ret)
    const e = await fail(
      decideReturn(s.container, {
        return_request_id: "ret_1",
        store_id: STORE,
        decision: "authorise",
        reason_code: "ok",
        actor: ADMIN,
      })
    )
    expect(e).toMatchObject({ code: "approval_required" })
    await decideReturn(s.container, {
      return_request_id: "ret_1",
      store_id: STORE,
      decision: "reject",
      reason_code: "late",
      actor: ADMIN,
    })
    expect(s.governance.authorize).toHaveBeenCalledTimes(1)
    expect(s.service.decideReturn).toHaveBeenCalledTimes(1)
  })

  it("advanceReturn passes straight to the module (no governance)", async () => {
    const s = setup()
    await advanceReturn(s.container, {
      return_request_id: "ret_1",
      store_id: STORE,
      to: "received",
      reason_code: "ok",
      actor: ADMIN,
    })
    expect(s.governance.authorize).not.toHaveBeenCalled()
  })
})

describe("risk screening and supplier gate", () => {
  it("riskRulesFromEnv defaults when unset and refuses invalid JSON or schema (fail closed)", () => {
    expect(riskRulesFromEnv({})).toBeDefined()
    expect(riskRulesFromEnv({ POST_PURCHASE_RISK_RULES: "  " })).toBeDefined()
    for (const bad of ["{", "null", '{"unknown":1}']) {
      try {
        riskRulesFromEnv({ POST_PURCHASE_RISK_RULES: bad })
        throw new Error("did not throw")
      } catch (e) {
        expect((e as { code?: string }).code).toBe("risk_rules_invalid")
      }
    }
  })

  it("screenOrderRisk answers 404 for another store's order and stores nothing", async () => {
    const s = setup({ risk: { store_id: "sc_b", facts: {} } })
    expect(
      await fail(
        screenOrderRisk(s.container, {
          order_id: "order_1",
          store_id: STORE,
          actor: SYSTEM,
        })
      )
    ).toMatchObject({ code: "order_not_found", status: 404 })
    expect(s.service.recordRiskAssessment).not.toHaveBeenCalled()
  })

  it("the supplier gate blocks on a cancelled order and on a pending refund, and passes a clean order", async () => {
    const cancelled = setup({
      facts: orderFacts({
        status: "canceled",
        canceled_at: "2026-12-01T00:00:00Z",
      }),
    })
    expect(
      await fail(
        assertSupplierSubmissionAllowed(cancelled.container, {
          order_id: "order_1",
          store_id: STORE,
        })
      )
    ).toMatchObject({ code: "supplier_submission_blocked", status: 409 })
    const pending = setup({
      service: { hasPendingRefund: jest.fn(async () => true) },
    })
    expect(
      await fail(
        assertSupplierSubmissionAllowed(pending.container, {
          order_id: "order_1",
          store_id: STORE,
        })
      )
    ).toMatchObject({ code: "supplier_submission_blocked" })
    const clean = setup()
    await expect(
      assertSupplierSubmissionAllowed(clean.container, {
        order_id: "order_1",
        store_id: STORE,
      })
    ).resolves.toBeUndefined()
    const other = setup({ facts: orderFacts({ store_id: "sc_b" }) })
    expect(
      await fail(
        assertSupplierSubmissionAllowed(other.container, {
          order_id: "order_1",
          store_id: STORE,
        })
      )
    ).toMatchObject({ code: "order_not_found" })
  })
})

describe("B185-03 supplier gate: a succeeded refund of ours blocks the purchase", () => {
  const input = { order_id: "order_1", store_id: STORE }

  it("blocks with refund_settled once our Stripe refund of the whole payment succeeded (Medusa records none)", async () => {
    const succeededRefundsForGate = jest.fn(async () => [
      {
        amount_minor: 5_000,
        reason_code: "order_cancelled",
        return_lines: null,
      },
    ])
    const t = setup({ service: { succeededRefundsForGate } })
    expect(
      await fail(assertSupplierSubmissionAllowed(t.container, input))
    ).toMatchObject({
      code: "supplier_submission_blocked",
      status: 409,
      details: { reasons: ["refund_settled"] },
    })
    expect(succeededRefundsForGate).toHaveBeenCalledWith("order_1", "eur")
  })

  it("fails closed when our refunds cannot be read", async () => {
    const t = setup({
      service: {
        succeededRefundsForGate: jest.fn(async () => {
          throw new Error("db down")
        }),
      },
    })
    await expect(
      assertSupplierSubmissionAllowed(t.container, input)
    ).rejects.toThrow("db down")
  })
})

describe("IR-263 supplier gate: only a refund that covers the line blocks the purchase", () => {
  const twoLines = orderFacts({
    lines: [
      { order_line_id: "line_1", quantity: 2, total_minor: 3_000 },
      { order_line_id: "line_2", quantity: 1, total_minor: 1_505 },
    ],
    shipping_total_minor: 495,
  })
  const so = (items: { order_line_id: string; quantity: number }[]) => ({
    id: "so_1",
    items,
  })
  const refund = (over: Record<string, unknown> = {}) => ({
    amount_minor: 495,
    reason_code: "other",
    return_lines: null,
    ...over,
  })
  const gate = (
    refunds: unknown[],
    supplier_order = so([
      { order_line_id: "line_1", quantity: 2 },
      { order_line_id: "line_2", quantity: 1 },
    ]),
    facts: unknown = twoLines
  ) => {
    const sum = (refunds as { amount_minor: number }[]).reduce(
      (a, r) => a + r.amount_minor,
      0
    )
    const t = setup({
      facts,
      service: {
        succeededRefundMinor: jest.fn(async () => sum),
        succeededRefundsForGate: jest.fn(async () => refunds),
      },
    })
    return {
      t,
      run: () =>
        assertSupplierSubmissionAllowed(t.container, {
          order_id: "order_1",
          store_id: STORE,
          supplier_order,
        }),
    }
  }

  it("a partial shipping refund does not block the rest of the order", async () => {
    const g = gate([refund()])
    await expect(g.run()).resolves.toBeUndefined()
    expect(g.t.exceptions.open).not.toHaveBeenCalled()
    expect(g.t.service.succeededRefundsForGate).toHaveBeenCalledWith(
      "order_1",
      "eur"
    )
  })

  it("a goodwill refund never blocks, even one as large as a line", async () => {
    const g = gate([refund({ amount_minor: 3_000, reason_code: "goodwill" })])
    await expect(g.run()).resolves.toBeUndefined()
    expect(g.t.exceptions.open).not.toHaveBeenCalled()
  })

  it("a refund of a line on another supplier order does not block this one", async () => {
    const g = gate(
      [
        refund({
          amount_minor: 1_505,
          reason_code: "order_cancelled",
          return_lines: null,
        }),
      ],
      so([{ order_line_id: "line_1", quantity: 2 }])
    )
    await expect(g.run()).resolves.toBeUndefined()
  })

  it("a refund of the whole captured amount blocks with refund_settled", async () => {
    const g = gate([refund({ amount_minor: 5_000, reason_code: "goodwill" })])
    expect(await fail(g.run())).toMatchObject({
      code: "supplier_submission_blocked",
      status: 409,
      details: { reasons: ["refund_settled"] },
    })
  })

  it("a return refund that covers every line of the supplier order blocks with refund_settled", async () => {
    const g = gate(
      [
        refund({
          amount_minor: 1_505,
          reason_code: "customer_return",
          return_lines: [{ order_line_id: "line_2", quantity: 1 }],
        }),
      ],
      so([{ order_line_id: "line_2", quantity: 1 }])
    )
    expect(await fail(g.run())).toMatchObject({
      details: { reasons: ["refund_settled"] },
    })
    expect(g.t.exceptions.open).not.toHaveBeenCalled()
  })

  it("a refund that covers only some lines of the supplier order holds it and opens an exception", async () => {
    const g = gate([
      refund({
        amount_minor: 1_505,
        reason_code: "customer_return",
        return_lines: [{ order_line_id: "line_2", quantity: 1 }],
      }),
    ])
    expect(await fail(g.run())).toMatchObject({
      code: "supplier_submission_blocked",
      status: 409,
      details: { reasons: ["refund_review"] },
    })
    expect(g.t.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "reconciliation_discrepancy",
        subject_type: "supplier_order",
        subject_id: "so_1",
        dedupe_key: "supplier_refund_review:so_1",
        reason_code: "refund_covers_lines",
        evidence: expect.objectContaining({ covered_lines: ["line_2"] }),
      })
    )
  })

  it("cannot tell which line a refund covers: holds visibly with an exception, never silently", async () => {
    // 3,000 could be line_1 in full; the record has no line link.
    const g = gate([refund({ amount_minor: 3_000, reason_code: "damaged" })])
    expect(await fail(g.run())).toMatchObject({
      details: { reasons: ["refund_review"] },
    })
    expect(g.t.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        reason_code: "refund_coverage_unclear",
        // 3,000 also reaches line_2 (1,505): both could be the refunded one.
        evidence: expect.objectContaining({
          unclear_lines: ["line_1", "line_2"],
        }),
      })
    )
  })

  it("an unreadable line total with a non-goodwill refund holds for review", async () => {
    const g = gate(
      [refund()],
      so([{ order_line_id: "line_1", quantity: 2 }]),
      orderFacts({ lines: [{ order_line_id: "line_1", quantity: 2 }] })
    )
    expect(await fail(g.run())).toMatchObject({
      details: { reasons: ["refund_review"] },
    })
  })

  it("a partly returned line holds for review (the supplier order would buy returned units)", async () => {
    const g = gate(
      [
        refund({
          amount_minor: 1_500,
          reason_code: "customer_return",
          return_lines: [{ order_line_id: "line_1", quantity: 1 }],
        }),
      ],
      so([{ order_line_id: "line_1", quantity: 2 }])
    )
    expect(await fail(g.run())).toMatchObject({
      details: { reasons: ["refund_review"] },
    })
  })

  it("still holds when the exception port is down (the 409 is the visible state)", async () => {
    const t = setup({
      facts: twoLines,
      exceptions: "throw",
      service: {
        succeededRefundMinor: jest.fn(async () => 3_000),
        succeededRefundsForGate: jest.fn(async () => [
          refund({ amount_minor: 3_000, reason_code: "damaged" }),
        ]),
      },
    })
    expect(
      await fail(
        assertSupplierSubmissionAllowed(t.container, {
          order_id: "order_1",
          store_id: STORE,
          supplier_order: so([{ order_line_id: "line_1", quantity: 2 }]),
        })
      )
    ).toMatchObject({ details: { reasons: ["refund_review"] } })
  })
})

describe("B106-03 supplier gate: a customer cancellation parks supplier submission", () => {
  const withOps = (status: string | Error) => {
    const s = setup()
    const get = jest.fn(async () => {
      if (status instanceof Error) throw status
      return { status }
    })
    const container = {
      resolve: (k: string) =>
        k === ORDER_OPS_MODULE ? { get } : s.container.resolve(k),
    }
    return { container, get }
  }
  const input = { order_id: "order_1", store_id: STORE }

  it("blocks while order_ops is cancellation_requested or cancelled (Medusa order still open)", async () => {
    for (const status of ["cancellation_requested", "cancelled"]) {
      const t = withOps(status)
      expect(
        await fail(assertSupplierSubmissionAllowed(t.container, input))
      ).toMatchObject({
        code: "supplier_submission_blocked",
        status: 409,
        details: { reasons: ["cancellation_requested"] },
      })
      expect(t.get).toHaveBeenCalledWith("order_1", STORE)
    }
  })

  it("passes routed and in-flight states, and an order without an order_ops record", async () => {
    for (const status of ["routed", "ready_for_routing", "in_fulfilment"])
      await expect(
        assertSupplierSubmissionAllowed(withOps(status).container, input)
      ).resolves.toBeUndefined()
    const missing = Object.assign(new Error("nf"), { code: "not_found" })
    await expect(
      assertSupplierSubmissionAllowed(withOps(missing).container, input)
    ).resolves.toBeUndefined()
  })

  it("an unreadable order_ops record fails closed (the error propagates, nothing is bought)", async () => {
    const down = Object.assign(new Error("db down"), { code: "db_error" })
    expect(
      await fail(
        assertSupplierSubmissionAllowed(withOps(down).container, input)
      )
    ).toBe(down)
  })

  it("still reports risk_review from the same single read", async () => {
    const t = withOps("risk_review")
    expect(
      await fail(assertSupplierSubmissionAllowed(t.container, input))
    ).toMatchObject({ details: { reasons: ["risk_review"] } })
    expect(t.get).toHaveBeenCalledTimes(1)
  })
})

describe("AG-015-11 gaps: cancel and retry wrappers, logging, requested refunds", () => {
  const base = { refund_request_id: "ref_1", store_id: STORE, actor: ADMIN }
  const failedRow = (over: Over = {}) =>
    refundRow({
      status: "failed",
      attempt: 2,
      governance_key: "gk2",
      governance_confirmed_at: new Date(),
      ...over,
    })

  it("cancelRefund hands the request to the module unchanged, with no governance call", async () => {
    const cancel = jest.fn(async () => refundRow({ status: "cancelled" }))
    const s = setup({ service: { cancelRefund: cancel } })
    const out = await cancelRefund(s.container, {
      refund_request_id: "ref_1",
      store_id: STORE,
      reason_code: "customer_withdrew",
      actor: ADMIN,
    })
    expect(out.status).toBe("cancelled")
    expect(cancel).toHaveBeenCalledWith({
      refund_request_id: "ref_1",
      store_id: STORE,
      reason_code: "customer_withdrew",
      actor: ADMIN,
    })
    expect(s.governance.authorize).not.toHaveBeenCalled()
  })

  it("retryRefund is executeRefund with retry: a non-admin is refused and nothing is sent", async () => {
    const s = setup({
      service: { getRefund: jest.fn(async () => failedRow()) },
    })
    expect(
      await fail(retryRefund(s.container, { ...base, actor: SYSTEM }))
    ).toMatchObject({ code: "admin_required", status: 403 })
    expect(s.executor.create).not.toHaveBeenCalled()
    expect(s.governance.authorize).not.toHaveBeenCalled()
  })

  it("a retry whose earlier attempts all moved no money goes on to a new attempt through governance", async () => {
    const s = setup({
      service: {
        getRefund: jest.fn(async () => failedRow()),
        beginRefundSubmission: jest.fn(async (i: any) =>
          refundRow({ status: "submitted", attempt: i.attempt })
        ),
      },
    })
    // attempt 1: never reached the provider; attempt 2: a failed refund (no money moved)
    s.executor.lookup
      .mockResolvedValueOnce({ kind: "absent" })
      .mockResolvedValueOnce({
        kind: "found",
        refund: {
          id: "re_x",
          status: "failed",
          amount_minor: 1_000,
          currency: "eur",
        },
      })
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    await retryRefund(s.container, base)
    expect(s.executor.lookup).toHaveBeenCalledTimes(2)
    expect(
      s.executor.lookup.mock.calls.map((c: any) => c[0].idempotency_key)
    ).toHaveLength(2)
    expect(s.governance.authorize).toHaveBeenCalledTimes(1)
    // the new attempt is number 3 and has its own governance key
    expect(
      (s.governance.authorize.mock.calls[0] as any)[0].idempotency_key
    ).toContain("3")
    expect(s.exceptions.open).not.toHaveBeenCalled()
  })

  it("a retry skips the provider check when the payment has no provider reference", async () => {
    const s = setup({
      service: {
        getRefund: jest.fn(async () =>
          failedRow({ provider_payment_ref: null })
        ),
      },
    })
    expect(
      await fail(executeRefund(s.container, { ...base, retry: true }))
    ).toMatchObject({ code: "payment_ref_missing" })
    expect(s.executor.lookup).not.toHaveBeenCalled()
  })

  it("a refund still in `requested` is first submitted for approval", async () => {
    const s = setup({
      service: {
        getRefund: jest.fn(async () => refundRow({ status: "requested" })),
        submitRefundForApproval: jest.fn(async () =>
          refundRow({ status: "awaiting_approval" })
        ),
      },
    })
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(outcome())
    await executeRefund(s.container, { ...base })
    expect(s.service.submitRefundForApproval).toHaveBeenCalledWith({
      refund_request_id: "ref_1",
      store_id: STORE,
      actor: ADMIN,
    })
    expect(s.governance.authorize).toHaveBeenCalledTimes(1)
  })

  it("a failed answer confirms failed, opens refund_failed once per attempt and books nothing", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    const failed = refundRow({
      status: "failed",
      attempt: 1,
      governance_key: "gk1",
    })
    s.service.getRefund
      // once for the order lock key (AG-015-12), once under the lock
      .mockResolvedValueOnce(refundRow({ status: "approved" }))
      .mockResolvedValueOnce(refundRow({ status: "approved" }))
      .mockResolvedValue(failed)
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        refund: failed,
        classified: {
          next: "failed",
          attempt_state: "failed",
          code: "card_declined",
        },
      })
    )
    await executeRefund(s.container, base)
    expect(s.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "gk1" },
      { status: "failed" }
    )
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "refund_failed",
        severity: "high",
        reason_code: "card_declined",
        dedupe_key: "refund_failed:ref_1:a1",
      })
    )
    expect(s.ledger.record).not.toHaveBeenCalled()
  })

  it("a failing governance confirm after a final answer is logged and leaves the refund for reconcile", async () => {
    const warn = jest.fn()
    const s = setup({
      governance: {
        confirm: jest.fn(async () => {
          throw new Error("down")
        }),
      },
    })
    const container = {
      resolve: (k: string) =>
        k === "logger" ? { warn } : s.container.resolve(k),
    }
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({
        refund: refundRow({
          status: "succeeded",
          attempt: 1,
          governance_key: "gk1",
        }),
        classified: { next: "succeeded", attempt_state: "sent", code: "ok" },
      })
    )
    await executeRefund(container, base)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("governance.confirm_failed")
    )
    expect(s.service.markGovernanceConfirmed).not.toHaveBeenCalled()
  })

  it("a refund that is already confirmed, or not final, is not confirmed again", async () => {
    const s = setup()
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    for (const refund of [
      refundRow({
        status: "succeeded",
        attempt: 1,
        governance_key: "gk1",
        governance_confirmed_at: new Date(),
        ledger_entry_id: "le_1",
      }),
      refundRow({ status: "submitted", attempt: 1, governance_key: "gk1" }),
      refundRow({
        status: "succeeded",
        attempt: 1,
        governance_key: null,
        ledger_entry_id: "le_1",
      }),
    ]) {
      s.service.recordRefundOutcome.mockResolvedValue(
        outcome({
          refund,
          classified: { next: "succeeded", attempt_state: "sent", code: "ok" },
        })
      )
      await executeRefund(s.container, base)
    }
    expect(s.governance.confirm).not.toHaveBeenCalled()
  })

  it("a missing exception port is logged with kind and subject only, and does not undo the step", async () => {
    const warn = jest.fn()
    const s = setup({ exceptions: null })
    const container = {
      resolve: (k: string) =>
        k === "logger" ? { warn } : s.container.resolve(k),
    }
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({ applied: false, late_refund: true })
    )
    await executeRefund(container, base)
    const line = String(warn.mock.calls[0][0])
    expect(line).toContain("exception.no_port")
    expect(line).toContain("reconciliation_discrepancy")
    expect(line).toContain("ref_1")
  })

  it("a throwing exception port is logged and does not fail the refund", async () => {
    const warn = jest.fn()
    const s = setup({ exceptions: "throw" })
    const container = {
      resolve: (k: string) =>
        k === "logger" ? { warn } : s.container.resolve(k),
    }
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({ applied: false, late_refund: true })
    )
    await expect(executeRefund(container, base)).resolves.toBeDefined()
    expect(String(warn.mock.calls[0][0])).toContain("exception.open_failed")
  })

  it("a malformed exception port (no open function) counts as missing", async () => {
    const s = setup({ exceptions: { open: undefined } })
    s.executor.create.mockResolvedValue({ kind: "unknown", code: "x" })
    s.service.recordRefundOutcome.mockResolvedValue(
      outcome({ applied: false, late_refund: true })
    )
    await expect(executeRefund(s.container, base)).resolves.toBeDefined()
  })
})

describe("AG-015-11 gaps: return policy and risk screening", () => {
  const create = {
    store_id: STORE,
    order_id: "order_1",
    reason_code: "damaged" as const,
    idempotency_key: "k",
    actor: ADMIN,
    lines: [{ order_line_id: "line_1", quantity: 1 }],
  }

  it("evaluates the return window from the delivery date and the injected clock", async () => {
    const s = setup({
      facts: orderFacts({ delivered_at: "2026-12-01T00:00:00Z" }),
    })
    await createReturn(s.container, {
      ...create,
      now: new Date("2026-12-05T00:00:00Z"),
    })
    const stored = s.service.createReturnRequest.mock.calls[0][0] as any
    expect(stored).toMatchObject({
      store_id: STORE,
      order_id: "order_1",
      market: "nl",
      reason_code: "damaged",
      idempotency_key: "k",
      actor: ADMIN,
      lines: create.lines,
    })
    expect(stored.policy).toBeDefined()
    expect(stored.policy_source).toBeDefined()
    expect(stored.evaluation).toBeDefined()
    const undelivered = setup({ facts: orderFacts({ delivered_at: null }) })
    await createReturn(undelivered.container, create)
    expect(
      (undelivered.service.createReturnRequest.mock.calls[0][0] as any)
        .evaluation
    ).not.toEqual(stored.evaluation)
  })

  const riskRead = (facts: Record<string, unknown> = {}) => ({
    store_id: STORE,
    facts: {
      order_id: "order_1",
      order_total_minor: 4_999,
      currency: "eur",
      billing_country: "NL",
      shipping_country: "NL",
      orders_in_window: 1,
      failed_payment_attempts: 0,
      ...facts,
    },
  })
  const assessment = (over: Over = {}) => ({
    id: "ra_1",
    decision: "risk_review",
    level: "high",
    score: 90,
    reasons: ["amount_high"],
    rule_version: "v1",
    exception_id: null,
    ...over,
  })

  it("a risk_review decision opens one exception bound to the order and links it", async () => {
    const s = setup({
      risk: riskRead(),
      service: {
        recordRiskAssessment: jest.fn(async () => ({
          assessment: assessment(),
          created: true,
        })),
        linkRiskException: jest.fn(async () =>
          assessment({ exception_id: "exc_1" })
        ),
      },
    })
    const out = await screenOrderRisk(s.container, {
      order_id: "order_1",
      store_id: STORE,
      actor: SYSTEM,
    })
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "risk_review",
        severity: "high",
        subject_type: "order",
        subject_id: "order_1",
        dedupe_key: "risk_review:order_1",
        reason_code: "amount_high",
        recommended_action: "review_order_risk",
      })
    )
    expect(s.service.linkRiskException).toHaveBeenCalledWith({
      assessment_id: "ra_1",
      store_id: STORE,
      exception_id: "exc_1",
    })
    expect(out.assessment.exception_id).toBe("exc_1")
  })

  it("a medium risk gets medium severity and falls back to a generic reason", async () => {
    const s = setup({
      risk: riskRead(),
      service: {
        recordRiskAssessment: jest.fn(async () => ({
          assessment: assessment({ level: "medium", reasons: [] }),
          created: true,
        })),
        linkRiskException: jest.fn(async () => assessment()),
      },
    })
    await screenOrderRisk(s.container, {
      order_id: "order_1",
      store_id: STORE,
      actor: SYSTEM,
    })
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "medium",
        reason_code: "risk_review",
      })
    )
  })

  it("does not open a second exception for an assessment that has one, or for an approved order", async () => {
    for (const a of [
      assessment({ exception_id: "exc_old" }),
      assessment({ decision: "approve" }),
    ]) {
      const s = setup({
        risk: riskRead(),
        service: {
          recordRiskAssessment: jest.fn(async () => ({
            assessment: a,
            created: false,
          })),
        },
      })
      const out = await screenOrderRisk(s.container, {
        order_id: "order_1",
        store_id: STORE,
        actor: SYSTEM,
      })
      expect(s.exceptions.open).not.toHaveBeenCalled()
      expect(out.created).toBe(false)
    }
  })

  it("keeps the assessment unlinked when the exception cannot be opened", async () => {
    const s = setup({
      risk: riskRead(),
      exceptions: "throw",
      service: {
        recordRiskAssessment: jest.fn(async () => ({
          assessment: assessment(),
          created: true,
        })),
        linkRiskException: jest.fn(),
      },
    })
    const out = await screenOrderRisk(s.container, {
      order_id: "order_1",
      store_id: STORE,
      actor: SYSTEM,
    })
    expect(s.service.linkRiskException).not.toHaveBeenCalled()
    expect(out.assessment.exception_id).toBeNull()
  })

  it("a missing risk read answers 404", async () => {
    const s = setup({ risk: null })
    expect(
      await fail(
        screenOrderRisk(s.container, {
          order_id: "order_1",
          store_id: STORE,
          actor: SYSTEM,
        })
      )
    ).toMatchObject({ code: "order_not_found", status: 404 })
  })
})

describe("B183-09: Stripe refund webhooks (refund.failed, charge.refund.updated)", () => {
  const SENT = new Date("2026-12-19T10:00:00Z")
  const submitted = (over: Over = {}) =>
    refundRow({
      id: "pprfd_1",
      status: "submitted",
      attempt: 1,
      governance_key: "gk1",
      sent_at: SENT,
      ...over,
    })
  const ev = (over: Over = {}) => ({
    event_type: "refund.failed",
    refund_id: "re_1",
    refund_request_id: "pprfd_1" as string | null,
    attempt: 1 as number | null,
    payment_intent_id: "pi_123" as string | null,
    status: "failed" as const,
    amount_minor: 1_000,
    currency: "eur",
    ...over,
  })

  /**
   * In-memory refund row whose recordRefundOutcome follows the module's
   * rules (service.ts recordRefundOutcome_): real classifier, applied only
   * to a submitted request on the same attempt, late_refund otherwise.
   */
  function world(row: any) {
    const state = { row: { ...row } }
    const s = setup({
      service: {
        findRefundForProviderEvent: jest.fn(async (q: any) =>
          q.refund_request_id === state.row.id ||
          (q.refund_request_id === null &&
            q.provider_refund_id === state.row.provider_refund_id)
            ? { ...state.row }
            : null
        ),
        getRefund: jest.fn(async () => ({ ...state.row })),
        recordRefundOutcome: jest.fn(async (i: any) => {
          const r = state.row
          const c = classifyLookup(
            { amount_minor: r.amount_minor, currency: r.currency },
            i.answer.lookup,
            r.sent_at,
            new Date(),
            i.answer.settle_ms
          ) as any
          const refund = i.answer.lookup.refund
          if (r.status !== "submitted" || i.attempt !== r.attempt) {
            const late_refund =
              refund.status !== "failed" &&
              refund.status !== "canceled" &&
              (i.attempt !== r.attempt || refund.id !== r.provider_refund_id)
            return {
              refund: { ...r },
              classified: c,
              applied: false,
              late_refund,
            }
          }
          state.row = {
            ...r,
            status: c.next,
            attempt_state: c.attempt_state,
            outcome_code: c.code,
            provider_refund_id: refund.id,
          }
          return {
            refund: { ...state.row },
            classified: c,
            applied: true,
            late_refund: false,
          }
        }),
      },
    })
    return { ...s, state }
  }
  const kinds = (s: any) =>
    s.exceptions.open.mock.calls.map((c: any[]) => [
      c[0].kind,
      c[0].severity,
      c[0].reason_code,
    ])

  it("refund.failed marks a submitted refund failed, confirms governance failed and opens one refund_failed exception with refund id and order", async () => {
    const w = world(submitted())
    const out = await applyStripeRefundEvent(w.container, ev())
    expect(out).toEqual({ result: "applied", refund_request_id: "pprfd_1" })
    expect(w.state.row.status).toBe("failed")
    expect(w.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "gk1" },
      { status: "failed" }
    )
    expect(w.exceptions.open).toHaveBeenCalledTimes(1)
    expect(w.exceptions.open.mock.calls[0][0]).toMatchObject({
      kind: "refund_failed",
      order_id: "order_1",
      subject_id: "pprfd_1",
      dedupe_key: "refund_failed:pprfd_1:a1",
      reason_code: "provider_failed",
      evidence: { provider_refund_id: "re_1", attempt: 1 },
      recommended_action: "retry_or_cancel_refund",
    })
    // Never retried automatically, never booked.
    expect(w.executor.create).not.toHaveBeenCalled()
    expect(w.executor.lookup).not.toHaveBeenCalled()
    expect(w.ledger.record).not.toHaveBeenCalled()
  })

  it("replay of the same refund.failed changes nothing and opens nothing new", async () => {
    const w = world(submitted())
    await applyStripeRefundEvent(w.container, ev())
    const opened = w.exceptions.open.mock.calls.length
    const confirms = w.governance.confirm.mock.calls.length
    const again = await applyStripeRefundEvent(w.container, ev())
    expect(again.result).toBe("ignored")
    expect(w.state.row.status).toBe("failed")
    expect(w.exceptions.open.mock.calls.length).toBe(opened)
    expect(w.governance.confirm.mock.calls.length).toBe(confirms)
    expect(w.executor.create).not.toHaveBeenCalled()
  })

  it("charge.refund.updated succeeded in the approved amount marks succeeded and books once; replay books nothing new", async () => {
    const w = world(submitted())
    const up = ev({ event_type: "charge.refund.updated", status: "succeeded" })
    expect((await applyStripeRefundEvent(w.container, up)).result).toBe(
      "applied"
    )
    expect(w.state.row.status).toBe("succeeded")
    expect(w.ledger.record).toHaveBeenCalledTimes(1)
    await applyStripeRefundEvent(w.container, up)
    expect(w.ledger.record).toHaveBeenCalledTimes(1)
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it.each([
    ["above", 1_001],
    ["below", 999],
  ])(
    "charge.refund.updated %s the approved amount is a critical mismatch, never succeeded or booked",
    async (_l, amount) => {
      const w = world(submitted())
      await applyStripeRefundEvent(
        w.container,
        ev({
          event_type: "charge.refund.updated",
          status: "succeeded",
          amount_minor: amount,
        })
      )
      expect(w.state.row.status).toBe("submitted")
      expect(w.state.row.attempt_state).toBe("mismatch")
      expect(w.ledger.record).not.toHaveBeenCalled()
      expect(w.governance.confirm).toHaveBeenCalledWith(
        { idempotency_key: "gk1" },
        { status: "uncertain" }
      )
      expect(kinds(w)).toEqual([
        ["reconciliation_discrepancy", "critical", "provider_amount_mismatch"],
      ])
    }
  )

  it("a currency other than the approved one is a mismatch too", async () => {
    const w = world(submitted())
    await applyStripeRefundEvent(
      w.container,
      ev({
        event_type: "charge.refund.updated",
        status: "succeeded",
        currency: "usd",
      })
    )
    expect(w.state.row.status).toBe("submitted")
    expect(w.ledger.record).not.toHaveBeenCalled()
  })

  it("charge.refund.updated pending keeps the refund submitted with no exception", async () => {
    const w = world(submitted())
    await applyStripeRefundEvent(
      w.container,
      ev({ event_type: "charge.refund.updated", status: "pending" })
    )
    expect(w.state.row.status).toBe("submitted")
    expect(w.state.row.attempt_state).toBe("pending")
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it("out of order: a stale pending update after the failure changes nothing", async () => {
    const w = world(submitted())
    await applyStripeRefundEvent(w.container, ev())
    const opened = w.exceptions.open.mock.calls.length
    await applyStripeRefundEvent(
      w.container,
      ev({ event_type: "charge.refund.updated", status: "pending" })
    )
    expect(w.state.row.status).toBe("failed")
    expect(w.exceptions.open.mock.calls.length).toBe(opened)
  })

  it("out of order: a failure after the refund was recorded succeeded is not flipped (ledger booked) but raises a critical exception, once per refund", async () => {
    const w = world(
      submitted({
        status: "succeeded",
        provider_refund_id: "re_1",
        ledger_entry_id: "le_1",
      })
    )
    const out = await applyStripeRefundEvent(w.container, ev())
    expect(out.result).toBe("failed_after_succeeded")
    expect(w.state.row.status).toBe("succeeded")
    expect(w.service.recordRefundOutcome).not.toHaveBeenCalled()
    expect(w.exceptions.open.mock.calls[0][0]).toMatchObject({
      kind: "refund_failed",
      severity: "critical",
      reason_code: "provider_failed_after_succeeded",
      dedupe_key: "refund_failed_after_success:pprfd_1:re_1",
      evidence: { provider_refund_id: "re_1", ledger_entry_id: "le_1" },
    })
  })

  it("failed after succeeded with the failure recorder following: no second exception, state unchanged", async () => {
    const w = world(
      submitted({
        status: "succeeded",
        provider_refund_id: "re_1",
        ledger_entry_id: "le_1",
      })
    )
    const out = await applyStripeRefundEvent(
      w.container,
      ev({ recorder_follows: true })
    )
    expect(out.result).toBe("failed_after_succeeded")
    expect(w.state.row.status).toBe("succeeded")
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it("a refund for an older attempt that may have moved money is escalated as a late refund, state unchanged", async () => {
    const w = world(submitted({ attempt: 2, provider_refund_id: null }))
    await applyStripeRefundEvent(
      w.container,
      ev({
        event_type: "charge.refund.updated",
        status: "succeeded",
        attempt: 1,
        refund_id: "re_old",
      })
    )
    expect(w.state.row.status).toBe("submitted")
    expect(kinds(w)).toEqual([
      ["reconciliation_discrepancy", "critical", "late_provider_refund"],
    ])
    expect(w.ledger.record).not.toHaveBeenCalled()
  })

  it("matches by Stripe refund id when the metadata is missing", async () => {
    const w = world(submitted({ provider_refund_id: "re_1" }))
    const out = await applyStripeRefundEvent(
      w.container,
      ev({ refund_request_id: null, attempt: null })
    )
    expect(out.result).toBe("applied")
    expect(w.state.row.status).toBe("failed")
  })

  it("an unknown refund id is ignored: no state change, no exception", async () => {
    const w = world(submitted())
    const out = await applyStripeRefundEvent(
      w.container,
      ev({ refund_request_id: null, attempt: null, refund_id: "re_other" })
    )
    expect(out).toEqual({ result: "unknown_refund" })
    expect(w.service.recordRefundOutcome).not.toHaveBeenCalled()
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it.each<[string, Over]>([
    ["another payment intent", { payment_intent_id: "pi_other" }],
    ["no payment intent", { payment_intent_id: null }],
    ["a future attempt", { attempt: 5 }],
  ])(
    "an event naming %s is a critical binding mismatch, state unchanged",
    async (_l, over) => {
      const w = world(submitted())
      const out = await applyStripeRefundEvent(w.container, ev(over))
      expect(out.result).toBe("binding_mismatch")
      expect(w.service.recordRefundOutcome).not.toHaveBeenCalled()
      expect(kinds(w)).toEqual([
        [
          "reconciliation_discrepancy",
          "critical",
          "refund_event_binding_mismatch",
        ],
      ])
    }
  )

  it("an event for a refund id other than the one recorded on the same attempt is a binding mismatch", async () => {
    const w = world(submitted({ provider_refund_id: "re_recorded" }))
    const out = await applyStripeRefundEvent(w.container, ev())
    expect(out.result).toBe("binding_mismatch")
    expect(w.state.row.status).toBe("submitted")
  })

  it("fails closed: a read error propagates (webhook answers 500), nothing is changed", async () => {
    const w = world(submitted())
    w.service.findRefundForProviderEvent.mockRejectedValueOnce(
      new Error("db down")
    )
    await expect(applyStripeRefundEvent(w.container, ev())).rejects.toThrow(
      "db down"
    )
    expect(w.service.recordRefundOutcome).not.toHaveBeenCalled()
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it("a failed refund for a request that was never sent is ignored", async () => {
    const w = world(submitted({ status: "approved", sent_at: null }))
    const out = await applyStripeRefundEvent(w.container, ev())
    expect(out.result).toBe("ignored")
    expect(w.service.recordRefundOutcome).not.toHaveBeenCalled()
    expect(w.exceptions.open).not.toHaveBeenCalled()
  })

  it("a succeeded refund for a request that was never sent changes nothing but raises a critical exception", async () => {
    const w = world(submitted({ status: "cancelled", sent_at: null }))
    const out = await applyStripeRefundEvent(
      w.container,
      ev({ event_type: "charge.refund.updated", status: "succeeded" })
    )
    expect(out.result).toBe("ignored")
    expect(w.state.row.status).toBe("cancelled")
    expect(w.ledger.record).not.toHaveBeenCalled()
    expect(kinds(w)).toEqual([
      [
        "reconciliation_discrepancy",
        "critical",
        "refund_event_for_unsent_request",
      ],
    ])
  })

  it("a succeeded refund recorded failed (not found) is escalated, not silently ignored", async () => {
    const w = world(
      submitted({
        status: "failed",
        provider_refund_id: null,
        outcome_code: "not_found_at_provider",
      })
    )
    await applyStripeRefundEvent(
      w.container,
      ev({ event_type: "charge.refund.updated", status: "succeeded" })
    )
    expect(w.state.row.status).toBe("failed")
    expect(kinds(w)).toEqual([
      ["reconciliation_discrepancy", "critical", "late_provider_refund"],
    ])
  })
})
