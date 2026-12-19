import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { ORDER_OPS_MODULE } from "../../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../../modules/post-purchase"
import { StripeRefundRefused } from "../../../modules/stripe-checkout/refund"
import {
  advanceReturn,
  assertSupplierSubmissionAllowed,
  cancelRefund,
  createRefund,
  createReturn,
  decideReturn,
  executeRefund,
  handleProviderRefundFailed,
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
    markRefundBooked: jest.fn(async () =>
      refundRow({ ledger_entry_id: "le_1" })
    ),
    getReturn: jest.fn(),
    decideReturn: jest.fn(async () => ({ id: "ret_1" })),
    createReturnRequest: jest.fn(async (i: unknown) => i),
    advanceReturn: jest.fn(async () => ({ id: "ret_1" })),
    hasPendingRefund: jest.fn(async () => false),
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
  const ledger = {
    record: jest.fn(async () => ({ entry: { id: "le_1" } })),
    correct: jest.fn(async () => ({ entry: { id: "le_c1" }, created: true })),
    chargebackEntriesForOrders: jest.fn(async () => [] as unknown[]),
  }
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

describe("provider refund failures (B167-02)", () => {
  const RID = "ref_1"
  const ev = (over: Record<string, unknown> = {}) =>
    ({
      action: "refund_failed",
      event_type: "refund.failed",
      provider_refund_id: "re_1",
      payment_intent_id: "pi_123",
      refund_request_id: RID,
      attempt: 1,
      amount_minor: 1_000,
      currency: "eur",
      status: "failed",
      failure_reason: "expired_or_canceled_card",
      ...over,
    }) as any
  const succeeded = refundRow({
    status: "succeeded",
    attempt: 1,
    provider_refund_id: "re_1",
    ledger_entry_id: "le_1",
    succeeded_at: new Date("2026-12-19T00:00:00Z"),
    governance_key: "gk1",
    governance_confirmed_at: new Date(),
  })
  const reversed = {
    ...succeeded,
    status: "failed",
    outcome_code: "provider_failed_after_success",
    ledger_entry_id: null,
  }

  it("a succeeded refund is failed, its booking corrected to zero and a critical refund_failed opened", async () => {
    const s = setup({
      service: {
        findRefundForProviderEvent: jest.fn(async () => succeeded),
        getRefund: jest.fn(async () => succeeded),
        markSucceededRefundFailed: jest.fn(async () => ({
          refund: reversed,
          applied: true,
          ledger_entry_id: "le_1",
        })),
      },
    })
    await expect(
      handleProviderRefundFailed(s.container as any, ev())
    ).resolves.toEqual({ outcome: "applied", refund_request_id: RID })
    expect(s.service.markSucceededRefundFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        provider_refund_id: "re_1",
        provider_status: "failed",
      })
    )
    // The booking input is the one `book` writes (same per-attempt key).
    expect(s.ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "customer_refund_ref",
        amount_minor: -1_000,
        idempotency_key: `${STORE}:customer_refund_ref:${RID}:v1`,
        source_ref: "stripe_test:re_1",
      })
    )
    expect(s.ledger.correct).toHaveBeenCalledWith(
      expect.objectContaining({
        corrects_entry_id: "le_1",
        amount_minor: 1_000,
        idempotency_key: `${STORE}:customer_refund_ref:${RID}:a1:reversal:v1`,
      })
    )
    expect(s.exceptions.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "refund_failed",
        severity: "critical",
        dedupe_key: `refund_failed:${RID}:a1`,
        reason_code: "provider_failed_after_success",
        evidence: expect.objectContaining({
          failure_reason: "expired_or_canceled_card",
        }),
      })
    )
  })

  it("an event for an earlier attempt, another refund id or a cancelled request changes nothing", async () => {
    for (const [row, e] of [
      [{ ...succeeded, attempt: 2 }, ev()],
      [succeeded, ev({ provider_refund_id: "re_other" })],
      [{ ...succeeded, status: "cancelled" }, ev()],
    ] as const) {
      const s = setup({
        service: {
          findRefundForProviderEvent: jest.fn(async () => row),
          getRefund: jest.fn(async () => row),
          markSucceededRefundFailed: jest.fn(),
          recordRefundOutcome: jest.fn(),
        },
      })
      await expect(
        handleProviderRefundFailed(s.container as any, e)
      ).resolves.toMatchObject({ outcome: "stale_attempt" })
      expect(s.service.markSucceededRefundFailed).not.toHaveBeenCalled()
      expect(s.service.recordRefundOutcome).not.toHaveBeenCalled()
      expect(s.ledger.correct).not.toHaveBeenCalled()
      expect(s.exceptions.open).not.toHaveBeenCalled()
    }
  })

  it("an unknown request or a payment, amount or currency mismatch is ignored without a lock or write", async () => {
    const none = setup({
      service: { findRefundForProviderEvent: jest.fn(async () => null) },
    })
    await expect(
      handleProviderRefundFailed(none.container as any, ev())
    ).resolves.toMatchObject({ outcome: "unknown_refund" })
    for (const e of [
      ev({ payment_intent_id: "pi_other" }),
      ev({ amount_minor: 999 }),
      ev({ currency: "usd" }),
    ]) {
      const s = setup({
        service: {
          findRefundForProviderEvent: jest.fn(async () => succeeded),
          markSucceededRefundFailed: jest.fn(),
        },
      })
      await expect(
        handleProviderRefundFailed(s.container as any, e)
      ).resolves.toMatchObject({ outcome: "mismatch" })
      expect(s.service.markSucceededRefundFailed).not.toHaveBeenCalled()
    }
  })

  it("fails (so Stripe delivers again) when the ledger correction or the exception cannot be written", async () => {
    const base = {
      findRefundForProviderEvent: jest.fn(async () => succeeded),
      getRefund: jest.fn(async () => succeeded),
      markSucceededRefundFailed: jest.fn(async () => ({
        refund: reversed,
        applied: true,
        ledger_entry_id: "le_1",
      })),
    }
    const ledgerDown = setup({
      service: base,
      ledger: {
        correct: jest.fn(async () => {
          throw new Error("down")
        }),
      },
    })
    await expect(
      handleProviderRefundFailed(ledgerDown.container as any, ev())
    ).rejects.toThrow("down")
    const portDown = setup({ service: base, exceptions: "throw" })
    expect(
      await fail(handleProviderRefundFailed(portDown.container as any, ev()))
    ).toMatchObject({ code: "exception_unavailable" })
  })

  it("a retry of a reversed refund first repeats the booking correction (healing a lost one)", async () => {
    const s = setup({
      service: { getRefund: jest.fn(async () => reversed) },
      executor: {
        lookup: jest.fn(async () => ({
          kind: "found",
          refund: {
            id: "re_1",
            status: "failed",
            amount_minor: 1_000,
            currency: "eur",
          },
        })),
      },
      governance: {
        authorize: jest.fn(async () => {
          throw new Error("stop here")
        }),
      },
    })
    await fail(
      retryRefund(s.container as any, {
        refund_request_id: RID,
        store_id: STORE,
        actor: ADMIN,
      })
    )
    expect(s.ledger.correct).toHaveBeenCalledWith(
      expect.objectContaining({
        corrects_entry_id: "le_1",
        idempotency_key: `${STORE}:customer_refund_ref:${RID}:a1:reversal:v1`,
      })
    )
  })

  it("refuses to send a refund while the order has a withdrawn, unreversed chargeback", async () => {
    const cb = (kind: string, amount_minor: number, id: string) => ({
      id,
      kind,
      amount_minor,
      currency: "eur",
      status: "confirmed",
      corrects_entry_id: null,
      order_id: "order_1",
    })
    const lost = setup({
      ledger: {
        chargebackEntriesForOrders: jest.fn(async () => [
          cb("chargeback", -1_000, "le_cb"),
        ]),
      },
    })
    const e = await fail(
      executeRefund(lost.container as any, {
        refund_request_id: RID,
        store_id: STORE,
        actor: ADMIN,
      })
    )
    expect(e).toMatchObject({ code: "order_disputed", status: 409 })
    expect(lost.executor.create).not.toHaveBeenCalled()
    expect(lost.governance.authorize).not.toHaveBeenCalled()

    // Reinstated (won): the pair nets to zero and does not block.
    const won = setup({
      ledger: {
        chargebackEntriesForOrders: jest.fn(async () => [
          cb("chargeback", -1_000, "le_cb"),
          cb("chargeback_reversal", 1_000, "le_cbr"),
        ]),
      },
    })
    await executeRefund(won.container as any, {
      refund_request_id: RID,
      store_id: STORE,
      actor: ADMIN,
    }).catch(() => undefined)
    expect(won.governance.authorize).toHaveBeenCalled()

    // Unreadable ledger: fail closed.
    const down = setup({
      ledger: {
        chargebackEntriesForOrders: jest.fn(async () => {
          throw new Error("down")
        }),
      },
    })
    expect(
      await fail(
        executeRefund(down.container as any, {
          refund_request_id: RID,
          store_id: STORE,
          actor: ADMIN,
        })
      )
    ).toMatchObject({ code: "ledger_unavailable" })
    expect(down.governance.authorize).not.toHaveBeenCalled()
  })
})
