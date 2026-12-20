import { Modules } from "@medusajs/framework/utils"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { SupplierOrderError } from "../../../lib/supplier-orders/errors"
import { SUPPLIER_ORDER_CONNECTORS_KEY } from "../../../lib/supplier-orders/registry"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { DEFAULT_RECONCILE_SETTLE_MS } from "../../../modules/supplier-order/service"
import {
  SupplierOrderFlowError,
  confirmation,
  createSupplierOrdersForOrder,
  offerDataObservedAt,
  reconcileSettleMs,
  reconcileSupplierOrder,
  recordShipment,
  recordShipmentStatus,
  submitSupplierOrder,
  syncShipmentsFromSupplier,
} from "../flows"
import { ORDER_FACTS_KEY, ROUTING_OFFERS_KEY } from "../sources"
import { assertSupplierSubmissionAllowed } from "../../post-purchase/flows"

// The cancelled-order / pending-refund gate (AG-009-03) has its own specs; here
// only the wiring into submit is checked.
jest.mock("../../post-purchase/flows", () => ({
  assertSupplierSubmissionAllowed: jest.fn(async () => undefined),
}))
const gate = assertSupplierSubmissionAllowed as jest.Mock
beforeEach(() => gate.mockReset().mockResolvedValue(undefined))

/**
 * Unit tests of the supplier order flows with a fake module service, fake
 * governance and a scripted simulation-style connector (mock, no network).
 * The real module and routes are covered by the module and HTTP specs.
 */

const STORE = "sc_store_a"
const ADMIN = { type: "admin" as const, id: "user_1" }
const SO = {
  id: "suord_1",
  order_id: "order_1",
  store_id: STORE,
  supplier_id: "sup_1",
  connector_id: "sim",
  connector_kind: "simulation",
  status: "draft",
  idempotency_key: "so:suord_1:v1",
  currency: "eur",
  destination_country: "NL",
  expected_cost_minor: 1300,
  confirmed_cost_minor: null as number | null,
  external_order_ref: null as string | null,
  items: [
    {
      id: "suoit_1",
      variant_id: "var_1",
      supplier_variant_ref: "ref-1",
      quantity: 2,
    },
  ],
}
const facts = (over: Record<string, unknown> = {}) => ({
  order_id: "order_1",
  store_id: STORE,
  currency: "eur",
  destination_country: "NL",
  lines: [{ order_line_id: "line_1", variant_id: "var_1", quantity: 2 }],
  payment: { verified: true, reason: "captured" },
  ...over,
})
const offer = (over: Record<string, unknown> = {}) => ({
  variant_id: "var_1",
  supplier_id: "sup_1",
  supplier_variant_ref: "ref-1",
  supplier_active: true,
  link_quarantined: false,
  sellable: "in_stock",
  stock_observed_at: new Date(Date.now() - 60_000).toISOString(),
  cost_minor: 650,
  cost_currency: "eur",
  approved_cost_minor: 650,
  cost_alert_threshold_bp: 500,
  ships_to: ["NL"],
  reliability_bp: null,
  preferred: false,
  ...over,
})
const ack = {
  external_order_ref: "SIM-1",
  status: "accepted",
  confirmed_cost_minor: 1300,
  currency: "eur",
  accepted_at: "2026-12-11T00:00:00Z",
}

function connector(over: Record<string, any> = {}) {
  return {
    id: "sim",
    kind: "simulation",
    capabilities: {
      find_by_idempotency_key: true,
      get_order: true,
      get_fulfilments: true,
      get_tracking: true,
    },
    createOrder: jest.fn(async () => ack),
    getOrder: jest.fn(async () => null as any),
    getFulfilments: jest.fn(async () => [] as any[]),
    getTracking: jest.fn(async () => [] as any[]),
    ...over,
  }
}

function setup(
  o: {
    facts?: any
    service?: Record<string, any>
    governance?: any
    connector?: any
    offers?: any[]
  } = {}
) {
  const conn = o.connector === undefined ? connector() : o.connector
  const governance = o.governance ?? {
    authorize: jest.fn(async () => ({
      decision: "allow",
      policy_version: "p1",
      reasons: [],
    })),
    confirm: jest.fn(async () => undefined),
    isPaused: jest.fn(async () => false),
  }
  const exceptions = new RecordingExceptionPort()
  const emitted: string[] = []
  const service: Record<string, jest.Mock> = {
    getSupplierOrder: jest.fn(async () => ({ ...SO })),
    claimSubmission: jest.fn(async () => ({
      submission: {
        id: "susub_1",
        attempt: 1,
        governance_key: "so:suord_1:attempt:1",
      },
      request: {
        supplier_order_id: SO.id,
        order_ref: SO.order_id,
        currency: "eur",
        destination_country: "NL",
        lines: [
          {
            line_ref: "suoit_1",
            supplier_variant_ref: "ref-1",
            quantity: 2,
            expected_cost_minor: 650,
          },
        ],
      },
      order: { ...SO, status: "submission_pending" },
      events: [],
      exceptions: [],
    })),
    recordGovernanceRefusal: jest.fn(async () => ({
      order: { ...SO, status: "blocked_by_policy" },
      events: [],
      exceptions: [],
    })),
    markSent: jest.fn(async () => ({ events: [], exceptions: [] })),
    recordSubmissionOutcome: jest.fn(async (i: any) => ({
      applied: true,
      order: {
        ...SO,
        status:
          i.outcome.kind === "accepted"
            ? "accepted"
            : i.outcome.kind === "uncertain"
              ? "submission_uncertain"
              : i.outcome.kind === "rejected"
                ? "rejected"
                : "submission_pending",
        confirmed_cost_minor:
          i.outcome.kind === "accepted"
            ? i.outcome.ack.confirmed_cost_minor
            : null,
      },
      events: [],
      exceptions: [],
    })),
    sweepSupplierOrder: jest.fn(async () => ({
      swept: false,
      events: [],
      exceptions: [],
    })),
    recordReconciliation: jest.fn(async () => ({
      order: { ...SO, status: "accepted" },
      governance: null,
      events: [],
      exceptions: [],
    })),
    createFromRouting: jest.fn(async () => ({
      supplier_orders: [SO],
      created: [SO.id],
      events: [],
      exceptions: [],
    })),
    recordShipment: jest.fn(async () => ({
      shipment: { id: "shpm_1" },
      events: [],
      exceptions: [],
    })),
    recordShipmentStatus: jest.fn(async () => ({
      applied: true,
      events: [],
      exceptions: [],
    })),
    getTrace: jest.fn(async () => ({
      supplier_orders: [{ id: SO.id, shipments: [] }],
    })),
    ...o.service,
  }
  const map: Record<string, unknown> = {
    [SUPPLIER_ORDER_MODULE]: service,
    [GOVERNANCE_PORT_KEY]: governance,
    [EXCEPTION_PORT_KEY]: exceptions,
    [ORDER_FACTS_KEY]: {
      read: jest.fn(async () => (o.facts === undefined ? facts() : o.facts)),
    },
    [ROUTING_OFFERS_KEY]: { offersFor: jest.fn(async () => o.offers ?? []) },
    [SUPPLIER_ORDER_CONNECTORS_KEY]: {
      forSupplier: () => conn,
      byId: (id: string) => (conn && id === conn.id ? conn : null),
    },
    [Modules.EVENT_BUS]: {
      emit: async (m: { name: string }) => void emitted.push(m.name),
    },
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`unregistered ${k}`)
      return map[k]
    },
  }
  return { container, service, governance, conn, exceptions, emitted }
}

async function failure(p: Promise<unknown>): Promise<any> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("did not throw")
}

const submit = (container: any, over: Record<string, unknown> = {}) =>
  submitSupplierOrder(container, {
    supplier_order_id: SO.id,
    store_id: STORE,
    actor: ADMIN,
    ...over,
  })

describe("pure helpers", () => {
  it("confirmation follows the recorded outcome", () => {
    expect(confirmation(undefined)).toEqual({ status: "uncertain" })
    expect(
      confirmation({
        applied: false,
        order: { ...SO, status: "accepted" } as any,
      })
    ).toEqual({ status: "uncertain" })
    expect(
      confirmation({
        applied: true,
        order: { ...SO, status: "accepted", confirmed_cost_minor: 900 } as any,
      })
    ).toEqual({ status: "succeeded", amount_minor: 900 })
    expect(
      confirmation({
        applied: true,
        order: { ...SO, status: "accepted", confirmed_cost_minor: null } as any,
      })
    ).toEqual({ status: "succeeded", amount_minor: undefined })
    expect(
      confirmation({
        applied: true,
        order: { ...SO, status: "submission_uncertain" } as any,
      })
    ).toEqual({ status: "uncertain" })
    expect(
      confirmation({
        applied: true,
        order: { ...SO, status: "rejected" } as any,
      })
    ).toEqual({ status: "failed" })
  })

  it("reads the reconcile settle window from the environment", () => {
    expect(reconcileSettleMs({})).toBe(DEFAULT_RECONCILE_SETTLE_MS)
    expect(DEFAULT_RECONCILE_SETTLE_MS).toBe(15 * 60_000)
    expect(reconcileSettleMs({ SUPPLIER_RECONCILE_SETTLE_MS: "" })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(reconcileSettleMs({ SUPPLIER_RECONCILE_SETTLE_MS: "0" })).toBe(0)
    expect(reconcileSettleMs({ SUPPLIER_RECONCILE_SETTLE_MS: "60000" })).toBe(
      60_000
    )
    for (const bad of ["-1", "abc", "1.5"])
      expect(reconcileSettleMs({ SUPPLIER_RECONCILE_SETTLE_MS: bad })).toBe(
        DEFAULT_RECONCILE_SETTLE_MS
      )
  })
})

describe("offer data observation time", () => {
  const order = {
    supplier_id: "sup_1",
    items: [
      { variant_id: "var_1", supplier_variant_ref: "ref-1" },
      { variant_id: "var_2", supplier_variant_ref: "ref-2" },
    ],
  }
  const at = (m: number) =>
    new Date(Date.UTC(2026, 11, 11, 17, m)).toISOString()
  const observed = (offers: any[], o: any = order) =>
    offerDataObservedAt(setup({ offers }).container, o)

  it("is the oldest item's freshest matching offer", async () => {
    expect(
      await observed([
        offer({ stock_observed_at: at(10) }),
        offer({ stock_observed_at: at(20) }),
        offer({
          variant_id: "var_2",
          supplier_variant_ref: "ref-2",
          stock_observed_at: at(15),
        }),
        offer({ supplier_id: "sup_2", stock_observed_at: at(59) }),
      ])
    ).toBe(at(15))
  })

  it("is undefined (stale for governance) when an item has no usable offer", async () => {
    expect(
      await observed([offer({ stock_observed_at: at(10) })])
    ).toBeUndefined()
    expect(
      await observed([
        offer({ stock_observed_at: at(10) }),
        offer({
          variant_id: "var_2",
          supplier_variant_ref: "other",
          stock_observed_at: at(10),
        }),
      ])
    ).toBeUndefined()
    expect(
      await observed(
        [
          offer({ stock_observed_at: null }),
          offer({ stock_observed_at: "not a date" }),
        ],
        { supplier_id: "sup_1", items: [order.items[0]] }
      )
    ).toBeUndefined()
    expect(
      await observed([], { supplier_id: "sup_1", items: [] })
    ).toBeUndefined()
  })
})

describe("create from routing", () => {
  const create = (container: any) =>
    createSupplierOrdersForOrder(container, {
      order_id: "order_1",
      store_id: STORE,
      actor: ADMIN,
    })

  it("routes a paid order and creates drafts with the connector per supplier", async () => {
    const t = setup({ offers: [offer()] })
    const r = await create(t.container)
    expect(r).toMatchObject({ status: "routed", created: [SO.id] })
    expect(t.service.createFromRouting.mock.calls[0][0]).toMatchObject({
      order_id: "order_1",
      store_id: STORE,
      destination_country: "NL",
      connectors: { sup_1: { id: "sim", kind: "simulation" } },
    })
  })

  it("leaves out suppliers without a connector", async () => {
    const t = setup({ offers: [offer()], connector: null })
    await create(t.container)
    expect(t.service.createFromRouting.mock.calls[0][0].connectors).toEqual({})
  })

  it("refuses an unknown order, another store's order and an unpaid order", async () => {
    expect(
      await failure(create(setup({ facts: null }).container))
    ).toMatchObject({ code: "not_found", status: 404 })
    expect(
      await failure(
        create(setup({ facts: facts({ store_id: "other" }) }).container)
      )
    ).toMatchObject({ code: "not_found" })
    const unpaid = await failure(
      create(
        setup({
          facts: facts({
            payment: { verified: false, reason: "order_cancelled" },
          }),
        }).container
      )
    )
    expect(unpaid).toBeInstanceOf(SupplierOrderFlowError)
    expect(unpaid).toMatchObject({
      code: "payment_not_verified",
      status: 409,
      details: { reason: "order_cancelled" },
    })
  })

  it("blocks an unknown destination and opens no_eligible_supplier", async () => {
    const t = setup({ facts: facts({ destination_country: null }) })
    const r = await create(t.container)
    expect(r).toEqual({
      status: "blocked",
      reasons: [{ order_line_id: "line_1", code: "destination_unknown" }],
    })
    expect(t.exceptions.opened).toEqual([
      expect.objectContaining({
        kind: "no_eligible_supplier",
        reason_code: "destination_unknown",
        subject_type: "order",
      }),
    ])
    expect(t.service.createFromRouting).not.toHaveBeenCalled()
  })

  it("an unknown destination with no lines still blocks with a generic reason", async () => {
    const t = setup({ facts: facts({ destination_country: null, lines: [] }) })
    expect(await create(t.container)).toEqual({
      status: "blocked",
      reasons: [],
    })
    expect(t.exceptions.opened[0]).toMatchObject({ reason_code: "blocked" })
  })

  it("refuses an order without routable lines", async () => {
    expect(
      await failure(create(setup({ facts: facts({ lines: [] }) }).container))
    ).toMatchObject({ code: "no_lines", status: 409 })
  })

  it("blocks when no offer is eligible", async () => {
    const t = setup({ offers: [] })
    const r = await create(t.container)
    expect(r.status).toBe("blocked")
    expect(t.service.createFromRouting).not.toHaveBeenCalled()
  })
})

describe("submit", () => {
  it("allow: claim, authorize, mark sent, send once, record, confirm succeeded", async () => {
    const observed = "2026-12-11T17:59:00.000Z"
    const t = setup({ offers: [offer({ stock_observed_at: observed })] })
    const r = await submit(t.container, { approval_id: "appr_1" })
    expect(r).toMatchObject({
      outcome: "accepted",
      attempt: 1,
      supplier_order: { status: "accepted" },
    })
    expect(t.governance.authorize.mock.calls[0][0]).toMatchObject({
      action: "supplier_order.submit",
      effect_mode: "simulation",
      amount_minor: 1300,
      risk: "high",
      approval_id: "appr_1",
      idempotency_key: "so:suord_1:attempt:1",
      market: "nl",
      data_observed_at: observed,
    })
    expect(t.conn.createOrder).toHaveBeenCalledTimes(1)
    expect((t.conn.createOrder.mock.calls[0] as any)[1]).toMatchObject({
      idempotency_key: "so:suord_1:v1",
    })
    expect(t.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "so:suord_1:attempt:1" },
      { status: "succeeded", amount_minor: 1300 }
    )
    expect(t.service.claimSubmission.mock.calls[0][0].worker_id).toBe(
      "admin_user_1"
    )
  })

  it("a live connector asks governance for a live effect", async () => {
    const t = setup({ connector: connector({ kind: "live" }) })
    t.service.getSupplierOrder.mockResolvedValue({
      ...SO,
      connector_kind: "live",
    })
    await submit(t.container, { worker_id: "w1" })
    expect(t.governance.authorize.mock.calls[0][0].effect_mode).toBe("live")
    expect(t.service.claimSubmission.mock.calls[0][0].worker_id).toBe("w1")
  })

  it("refuses unpaid orders and a missing or mismatched connector before claiming", async () => {
    const unpaid = setup({
      facts: facts({ payment: { verified: false, reason: "not_captured" } }),
    })
    expect(await failure(submit(unpaid.container))).toMatchObject({
      code: "payment_not_verified",
    })
    const none = setup({ connector: null })
    expect(await failure(submit(none.container))).toMatchObject({
      code: "connector_unavailable",
      status: 409,
    })
    const mismatch = setup({ connector: connector({ kind: "live" }) })
    expect(await failure(submit(mismatch.container))).toMatchObject({
      code: "connector_unavailable",
    })
    for (const t of [unpaid, none, mismatch])
      expect(t.service.claimSubmission).not.toHaveBeenCalled()
  })

  it("the supplier gate blocks the submission before claiming or asking governance", async () => {
    const t = setup()
    const blocked = Object.assign(new Error("blocked"), {
      code: "supplier_submission_blocked",
      status: 409,
    })
    gate.mockRejectedValueOnce(blocked)
    expect(await failure(submit(t.container))).toBe(blocked)
    // IR-263: the gate gets the supplier order so it can tell which lines a
    // succeeded refund covers.
    expect(gate).toHaveBeenCalledWith(t.container, {
      order_id: "order_1",
      store_id: STORE,
      supplier_order: expect.objectContaining({ id: "suord_1" }),
    })
    expect(t.service.claimSubmission).not.toHaveBeenCalled()
    expect(t.governance.authorize).not.toHaveBeenCalled()
  })

  it("a block that appears after governance allowed stops the send: governance hears failed, nothing is marked sent or sent", async () => {
    const t = setup()
    const blocked = Object.assign(new Error("blocked"), {
      code: "supplier_submission_blocked",
      status: 409,
    })
    gate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(blocked)
    expect(await failure(submit(t.container))).toBe(blocked)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(t.governance.authorize).toHaveBeenCalledTimes(1)
    expect(t.service.markSent).not.toHaveBeenCalled()
    expect(t.governance.confirm).toHaveBeenCalledWith(expect.anything(), {
      status: "failed",
    })
  })

  it("a refused claim settles its events and rethrows", async () => {
    const err = Object.assign(new Error("busy"), {
      code: "claim_conflict",
      events: [],
      exceptions: [],
    })
    const t = setup({
      service: { claimSubmission: jest.fn(async () => Promise.reject(err)) },
    })
    expect(await failure(submit(t.container))).toBe(err)
    expect(t.governance.authorize).not.toHaveBeenCalled()
  })

  it("deny: refusal recorded, 403 governance_denied, nothing sent or confirmed", async () => {
    const t = setup({
      governance: {
        authorize: jest.fn(async () => ({
          decision: "deny",
          policy_version: "p1",
          reasons: ["over_budget"],
        })),
        confirm: jest.fn(),
        isPaused: jest.fn(async () => false),
      },
    })
    const e = await failure(submit(t.container))
    expect(e).toMatchObject({
      code: "governance_denied",
      status: 403,
      details: { reasons: ["over_budget"] },
    })
    expect(t.service.recordGovernanceRefusal).toHaveBeenCalled()
    expect(t.conn.createOrder).not.toHaveBeenCalled()
    expect(t.governance.confirm).not.toHaveBeenCalled()
  })

  it("require_approval: 403 approval_required with the request id", async () => {
    const t = setup({
      governance: {
        authorize: jest.fn(async () => ({
          decision: "require_approval",
          policy_version: "p1",
          reasons: ["high_risk"],
          approval_request_id: "apr_1",
        })),
        confirm: jest.fn(),
        isPaused: jest.fn(async () => false),
      },
    })
    expect(await failure(submit(t.container))).toMatchObject({
      code: "approval_required",
      status: 403,
      details: { approval_request_id: "apr_1" },
    })
    expect(t.conn.createOrder).not.toHaveBeenCalled()
  })

  it("a governance failure counts as deny", async () => {
    const t = setup({
      governance: {
        authorize: jest.fn(async () => Promise.reject(new Error("down"))),
        confirm: jest.fn(),
        isPaused: jest.fn(async () => false),
      },
    })
    expect(await failure(submit(t.container))).toMatchObject({
      code: "governance_denied",
    })
    expect(
      t.service.recordGovernanceRefusal.mock.calls[0][0].authorization
    ).toMatchObject({ decision: "deny", reasons: ["governance_unavailable"] })
  })

  it("a failed markSent confirms failed and sends nothing", async () => {
    const t = setup({
      service: {
        markSent: jest.fn(async () => Promise.reject(new Error("lease lost"))),
      },
    })
    t.governance.confirm.mockRejectedValueOnce(new Error("ignored"))
    expect((await failure(submit(t.container))).message).toBe("lease lost")
    expect(t.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "so:suord_1:attempt:1" },
      { status: "failed" }
    )
    expect(t.conn.createOrder).not.toHaveBeenCalled()
  })

  it.each([
    [
      new SupplierOrderError("supplier_rejected", "rejected", false),
      { kind: "rejected", code: "supplier_rejected" },
      { status: "failed" },
    ],
    [
      new SupplierOrderError(
        "timeout_before_send",
        "definitely_not_sent",
        true
      ),
      { kind: "not_sent", code: "timeout_before_send", retryable: true },
      { status: "failed" },
    ],
    [
      new SupplierOrderError("timeout_after_send", "maybe_sent", false),
      { kind: "uncertain", code: "timeout_after_send" },
      { status: "uncertain" },
    ],
    [
      new Error("socket hang up"),
      { kind: "uncertain", code: "unexpected_error" },
      { status: "uncertain" },
    ],
  ])("maps a connector failure %#", async (thrown, outcome, confirmed) => {
    const t = setup({
      connector: connector({
        createOrder: jest.fn(async () => Promise.reject(thrown)),
      }),
    })
    const r = await submit(t.container)
    expect(r.outcome).toBe(outcome.kind)
    expect(t.service.recordSubmissionOutcome.mock.calls[0][0].outcome).toEqual(
      outcome
    )
    expect(t.governance.confirm.mock.calls[0][1]).toEqual(confirmed)
  })

  it("a connector slower than the timeout is maybe sent", async () => {
    const t = setup({
      connector: connector({
        createOrder: jest.fn(() => new Promise(() => undefined)),
      }),
    })
    const r = await submit(t.container, { timeout_ms: 5 })
    expect(r.outcome).toBe("uncertain")
    expect(t.service.recordSubmissionOutcome.mock.calls[0][0].outcome).toEqual({
      kind: "uncertain",
      code: "timeout",
    })
    expect(t.service.markSent.mock.calls[0][0].send_lease_ms).toBe(60_005)
  })

  it("governance always hears back after a send, even when recording fails", async () => {
    const t = setup({
      service: {
        recordSubmissionOutcome: jest.fn(async () =>
          Promise.reject(new Error("db down"))
        ),
      },
    })
    expect((await failure(submit(t.container))).message).toBe("db down")
    expect(t.conn.createOrder).toHaveBeenCalledTimes(1)
    expect(t.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "so:suord_1:attempt:1" },
      { status: "uncertain" }
    )
  })

  it("B106-03 duplicate prevention: every attempt sends the one supplier key, governance gets a key per attempt", async () => {
    let attempt = 0
    const t = setup({
      connector: connector({
        createOrder: jest
          .fn()
          .mockRejectedValueOnce(
            new SupplierOrderError(
              "timeout_before_send",
              "definitely_not_sent",
              true
            )
          )
          .mockResolvedValueOnce({
            external_order_ref: "SUP-1",
            confirmed_cost_minor: 1300,
            currency: "eur",
          }),
      }),
    })
    const base = t.service.claimSubmission.getMockImplementation()!
    t.service.claimSubmission.mockImplementation(async (i: any) => {
      attempt += 1
      const c: any = await base(i)
      return {
        ...c,
        submission: {
          id: `susub_${attempt}`,
          attempt,
          governance_key: `so:suord_1:attempt:${attempt}`,
        },
      }
    })
    expect((await submit(t.container)).outcome).toBe("not_sent")
    expect((await submit(t.container)).outcome).toBe("accepted")
    const keys = t.conn.createOrder.mock.calls.map(
      (c: any) => c[1].idempotency_key
    )
    expect(keys).toEqual(["so:suord_1:v1", "so:suord_1:v1"])
    expect(
      t.governance.authorize.mock.calls.map((c: any) => c[0].idempotency_key)
    ).toEqual(["so:suord_1:attempt:1", "so:suord_1:attempt:2"])
    expect(
      t.service.recordSubmissionOutcome.mock.calls.map(
        (c: any) => c[0].submission_id
      )
    ).toEqual(["susub_1", "susub_2"])
  })

  it("B106-03 timeout: a connector that answers after the timeout is recorded once, as uncertain", async () => {
    let resolveLate: (v: unknown) => void = () => undefined
    const t = setup({
      connector: connector({
        createOrder: jest.fn(() => new Promise((r) => (resolveLate = r))),
      }),
    })
    const r = await submit(t.container, { timeout_ms: 5 })
    resolveLate({
      external_order_ref: "SUP-LATE",
      confirmed_cost_minor: 1300,
      currency: "eur",
    })
    await new Promise((r) => setImmediate(r))
    expect(r.outcome).toBe("uncertain")
    expect(t.service.recordSubmissionOutcome).toHaveBeenCalledTimes(1)
    expect(t.conn.createOrder).toHaveBeenCalledTimes(1)
    expect(t.governance.confirm).toHaveBeenCalledTimes(1)
  })

  it("an answer that was not applied is confirmed as uncertain", async () => {
    const t = setup({
      service: {
        recordSubmissionOutcome: jest.fn(async () => ({
          applied: false,
          order: { ...SO, status: "submission_uncertain" },
          events: [],
          exceptions: [],
        })),
      },
    })
    await submit(t.container)
    expect(t.governance.confirm.mock.calls[0][1]).toEqual({
      status: "uncertain",
    })
  })
})

describe("reconcile", () => {
  const uncertain = { ...SO, status: "submission_uncertain" }
  const reconcile = (container: any) =>
    reconcileSupplierOrder(container, {
      supplier_order_id: SO.id,
      store_id: STORE,
      actor: ADMIN,
    })
  const withOrder = (o: Record<string, any> = {}) => {
    const t = setup(o)
    t.service.getSupplierOrder.mockResolvedValue({ ...uncertain })
    return t
  }
  const result = (t: ReturnType<typeof setup>) =>
    t.service.recordReconciliation.mock.calls[0][0].result

  it("sweeps only the target order, then refuses an order that is not uncertain", async () => {
    const t = setup()
    expect(await failure(reconcile(t.container))).toMatchObject({
      code: "invalid_state",
      status: 409,
    })
    expect(t.service.sweepSupplierOrder).toHaveBeenCalledWith({
      supplier_order_id: SO.id,
      store_id: STORE,
    })
  })

  it("finds by idempotency key and passes the settle window", async () => {
    const snap = {
      external_order_ref: "SIM-1",
      idempotency_key: SO.idempotency_key,
      status: "accepted",
      confirmed_cost_minor: 1300,
      currency: "eur",
    }
    const t = withOrder({
      connector: connector({ getOrder: jest.fn(async () => snap) }),
    })
    const r = await reconcile(t.container)
    expect(r.result).toBe("found")
    expect(result(t)).toEqual({ kind: "found", snapshot: snap })
    expect(t.service.recordReconciliation.mock.calls[0][0].settle_ms).toBe(
      reconcileSettleMs()
    )
    expect(t.conn.getOrder).toHaveBeenCalledWith({
      idempotency_key: SO.idempotency_key,
    })
  })

  it("absent by key, unknown without a connector or capability", async () => {
    const absent = withOrder()
    await reconcile(absent.container)
    expect(result(absent)).toEqual({ kind: "absent" })

    const none = withOrder({ connector: null })
    await reconcile(none.container)
    expect(result(none)).toEqual({
      kind: "unknown",
      code: "connector_unavailable",
    })

    const blind = withOrder({
      connector: connector({
        capabilities: { find_by_idempotency_key: false, get_order: false },
      }),
    })
    await reconcile(blind.container)
    expect(result(blind)).toEqual({
      kind: "unknown",
      code: "capability_unsupported",
    })
  })

  it("looks up by external reference when the key lookup is unsupported", async () => {
    const caps = { find_by_idempotency_key: false, get_order: true }
    const found = setup({
      connector: connector({
        capabilities: caps,
        getOrder: jest.fn(async () => ({ status: "accepted" })),
      }),
    })
    found.service.getSupplierOrder.mockResolvedValue({
      ...uncertain,
      external_order_ref: "SIM-9",
    })
    await reconcile(found.container)
    expect(found.conn.getOrder).toHaveBeenCalledWith({
      external_order_ref: "SIM-9",
    })
    expect(result(found).kind).toBe("found")

    const missing = setup({ connector: connector({ capabilities: caps }) })
    missing.service.getSupplierOrder.mockResolvedValue({
      ...uncertain,
      external_order_ref: "SIM-9",
    })
    await reconcile(missing.container)
    expect(result(missing)).toEqual({
      kind: "unknown",
      code: "not_found_by_ref",
    })

    const noRef = withOrder({ connector: connector({ capabilities: caps }) })
    await reconcile(noRef.container)
    expect(result(noRef)).toEqual({
      kind: "unknown",
      code: "capability_unsupported",
    })
  })

  it("a failing lookup is unknown", async () => {
    const coded = withOrder({
      connector: connector({
        getOrder: jest.fn(async () =>
          Promise.reject(
            new SupplierOrderError("invalid_response", "maybe_sent", false)
          )
        ),
      }),
    })
    await reconcile(coded.container)
    expect(result(coded)).toEqual({ kind: "unknown", code: "invalid_response" })
    const other = withOrder({
      connector: connector({
        getOrder: jest.fn(async () => Promise.reject(new Error("boom"))),
      }),
    })
    await reconcile(other.container)
    expect(result(other)).toEqual({ kind: "unknown", code: "lookup_failed" })
  })

  it("confirms a settled attempt to governance", async () => {
    const ok = withOrder({
      service: {
        recordReconciliation: jest.fn(async () => ({
          order: { ...SO, status: "accepted" },
          governance: {
            idempotency_key: "so:suord_1:attempt:1",
            status: "succeeded",
            amount_minor: 1300,
          },
          events: [],
          exceptions: [],
        })),
      },
    })
    ok.service.getSupplierOrder.mockResolvedValue({ ...uncertain })
    await reconcile(ok.container)
    expect(ok.governance.confirm).toHaveBeenCalledWith(
      { idempotency_key: "so:suord_1:attempt:1" },
      { status: "succeeded", amount_minor: 1300 }
    )
    const noCost = withOrder({
      service: {
        recordReconciliation: jest.fn(async () => ({
          order: { ...SO, status: "accepted" },
          governance: {
            idempotency_key: "k",
            status: "succeeded",
            amount_minor: null,
          },
          events: [],
          exceptions: [],
        })),
      },
    })
    noCost.service.getSupplierOrder.mockResolvedValue({ ...uncertain })
    await reconcile(noCost.container)
    expect(noCost.governance.confirm.mock.calls[0][1]).toEqual({
      status: "succeeded",
      amount_minor: undefined,
    })
    const failed = withOrder({
      service: {
        recordReconciliation: jest.fn(async () => ({
          order: { ...SO, status: "rejected" },
          governance: { idempotency_key: "k", status: "failed" },
          events: [],
          exceptions: [],
        })),
      },
    })
    failed.service.getSupplierOrder.mockResolvedValue({ ...uncertain })
    failed.governance.confirm.mockRejectedValueOnce(new Error("ignored"))
    await reconcile(failed.container)
    expect(failed.governance.confirm.mock.calls[0][1]).toEqual({
      status: "failed",
    })
  })
})

describe("sync shipments from the supplier", () => {
  const accepted = { ...SO, status: "accepted", external_order_ref: "SIM-1" }
  const sync = (container: any) =>
    syncShipmentsFromSupplier(container, {
      supplier_order_id: SO.id,
      store_id: STORE,
    })
  const fulfilment = (over: Record<string, unknown> = {}) => ({
    external_shipment_ref: "SIM-1-p1",
    lines: [{ supplier_variant_ref: "ref-1", quantity: 2 }],
    carrier_code: "simulation",
    tracking_number: "SIM123456",
    tracking_url: null,
    shipped_at: "2026-12-11T00:00:00Z",
    ...over,
  })

  it("refuses an order the supplier has not accepted, or without a connector", async () => {
    expect(await failure(sync(setup().container))).toMatchObject({
      code: "invalid_state",
    })
    const none = setup({ connector: null })
    none.service.getSupplierOrder.mockResolvedValue(accepted)
    expect(await failure(sync(none.container))).toMatchObject({
      code: "connector_unavailable",
    })
  })

  it("records new fulfilments, skips known ones, refuses overfull ones", async () => {
    const t = setup({
      connector: connector({
        getFulfilments: jest.fn(async () => [
          fulfilment(),
          fulfilment({ external_shipment_ref: "SIM-1-known" }),
          fulfilment({
            external_shipment_ref: "SIM-1-p2",
            lines: [{ supplier_variant_ref: "ref-1", quantity: 1 }],
          }),
          fulfilment({
            external_shipment_ref: "SIM-1-p3",
            lines: [{ supplier_variant_ref: "unknown", quantity: 1 }],
          }),
        ]),
      }),
      service: {
        getTrace: jest.fn(async () => ({
          supplier_orders: [
            {
              id: SO.id,
              shipments: [{ external_shipment_ref: "SIM-1-known", items: [] }],
            },
          ],
        })),
      },
    })
    t.service.getSupplierOrder.mockResolvedValue(accepted)
    const r = await sync(t.container)
    expect(r.shipments_recorded).toEqual(["shpm_1"])
    expect(r.shipments_refused).toEqual([
      { external_shipment_ref: "SIM-1-p2", code: "quantity_exceeded" },
      { external_shipment_ref: "SIM-1-p3", code: "quantity_exceeded" },
    ])
    expect(t.service.recordShipment.mock.calls[0][0]).toMatchObject({
      source: "supplier",
      external_shipment_ref: "SIM-1-p1",
      items: [{ supplier_order_item_id: "suoit_1", quantity: 2 }],
    })
  })

  it("counts quantities already shipped", async () => {
    const t = setup({
      connector: connector({
        getFulfilments: jest.fn(async () => [
          fulfilment({
            lines: [{ supplier_variant_ref: "ref-1", quantity: 1 }],
          }),
        ]),
      }),
      service: {
        getTrace: jest.fn(async () => ({
          supplier_orders: [
            {
              id: SO.id,
              shipments: [
                {
                  external_shipment_ref: "admin:x",
                  items: [{ supplier_order_item_id: "suoit_1", quantity: 1 }],
                },
              ],
            },
          ],
        })),
      },
    })
    t.service.getSupplierOrder.mockResolvedValue(accepted)
    const r = await sync(t.container)
    expect(r.shipments_recorded).toHaveLength(1)
    expect(t.service.recordShipment.mock.calls[0][0].items).toEqual([
      { supplier_order_item_id: "suoit_1", quantity: 1 },
    ])
  })

  it("applies tracking, tolerates unknown shipments and rethrows other errors", async () => {
    const track = (ref: string) => ({
      external_shipment_ref: ref,
      status: "in_transit",
      observed_at: "2026-12-11T01:00:00Z",
      raw_code: null,
      estimated_delivery: null,
    })
    const t = setup({
      connector: connector({
        getTracking: jest.fn(async () => [track("SIM-1-p1"), track("gone")]),
      }),
      service: {
        recordShipmentStatus: jest.fn(async (i: any) =>
          i.external_shipment_ref === "gone"
            ? Promise.reject(Object.assign(new Error("nf"), { status: 404 }))
            : { applied: true, events: [], exceptions: [] }
        ),
      },
    })
    t.service.getSupplierOrder.mockResolvedValue(accepted)
    const r = await sync(t.container)
    expect(r.tracking).toEqual([
      { external_shipment_ref: "SIM-1-p1", applied: true },
      { external_shipment_ref: "gone", applied: false },
    ])

    const bad = setup({
      connector: connector({ getTracking: jest.fn(async () => [track("x")]) }),
      service: {
        recordShipmentStatus: jest.fn(async () =>
          Promise.reject(Object.assign(new Error("conflict"), { status: 409 }))
        ),
      },
    })
    bad.service.getSupplierOrder.mockResolvedValue(accepted)
    expect((await failure(sync(bad.container))).message).toBe("conflict")
  })

  it("skips what the connector cannot do", async () => {
    const t = setup({
      connector: connector({
        capabilities: { get_fulfilments: false, get_tracking: false },
      }),
    })
    t.service.getSupplierOrder.mockResolvedValue(accepted)
    const r = await sync(t.container)
    expect(r).toMatchObject({
      shipments_recorded: [],
      shipments_refused: [],
      tracking: [],
    })
    expect(t.conn.getFulfilments).not.toHaveBeenCalled()
  })
})

describe("shipment wrappers", () => {
  it("record through the module and settle", async () => {
    const t = setup()
    const input = { supplier_order_id: SO.id, store_id: STORE } as any
    expect(await recordShipment(t.container, input)).toMatchObject({
      shipment: { id: "shpm_1" },
    })
    expect(t.service.recordShipment).toHaveBeenCalledWith(input)
    expect(await recordShipmentStatus(t.container, input)).toMatchObject({
      applied: true,
    })
    expect(t.service.recordShipmentStatus).toHaveBeenCalledWith(input)
  })
})
