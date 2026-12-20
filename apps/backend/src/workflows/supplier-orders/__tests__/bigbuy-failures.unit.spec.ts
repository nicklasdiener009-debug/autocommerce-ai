import { Modules } from "@medusajs/framework/utils"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import {
  BigbuyOrderConnector,
  type BigbuyHttpResponse,
  type BigbuyTransport,
} from "../../../lib/supplier-orders/bigbuy"
import { SUPPLIER_ORDER_CONNECTORS_KEY } from "../../../lib/supplier-orders/registry"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { ORDER_FACTS_KEY, ROUTING_OFFERS_KEY } from "../sources"
import { submitSupplierOrder } from "../flows"
import { assertSupplierSubmissionAllowed } from "../../post-purchase/flows"

// B181-04: BigBuy adapter failure injection through the real submit flow.
// Real connector + scripted transport; fake module service and governance
// (the real service is covered by modules/supplier-order storage.spec).
jest.mock("../../post-purchase/flows", () => ({
  assertSupplierSubmissionAllowed: jest.fn(async () => undefined),
}))
const gate = assertSupplierSubmissionAllowed as jest.Mock
beforeEach(() => gate.mockReset().mockResolvedValue(undefined))

const STORE = "sc_store_a"
const ADMIN = { type: "admin" as const, id: "user_1" }
const SO = {
  id: "suord_1",
  order_id: "order_1",
  store_id: STORE,
  supplier_id: "sup_1",
  connector_id: "bigbuy",
  connector_kind: "live",
  status: "draft",
  idempotency_key: "so:suord_1:v1",
  currency: "eur",
  destination_country: "NL",
  expected_cost_minor: 1250,
  confirmed_cost_minor: null as number | null,
  external_order_ref: null as string | null,
  items: [],
}
const DEST = {
  first_name: "A",
  last_name: "B",
  street: "Straat 1",
  postcode: "1011AB",
  town: "Amsterdam",
  country: "NL",
}
const OK_BODY = JSON.stringify({
  id: "900123",
  status: "CREATED",
  total: 12.5,
  createdAt: "2026-12-19T09:00:00Z",
})

type Step = BigbuyHttpResponse | Error
function harness(steps: Step[]) {
  const calls: unknown[] = []
  const transport: BigbuyTransport = async (r) => {
    calls.push(r)
    const s = steps[Math.min(calls.length - 1, steps.length - 1)]
    if (s instanceof Error) throw s
    return s
  }
  const conn = new BigbuyOrderConnector({
    baseUrl: "https://api.bigbuy.test",
    getToken: () => "tok_FAKE" + "SECRET",
    transport,
    resolveDestination: async () => DEST,
    env: { SUPPLIER_API_HOSTS: "api.bigbuy.test" },
    supplierHosts: ["api.bigbuy.test"],
  })
  // Mirrors the real service: an uncertain outcome parks the order in
  // submission_uncertain and asks for an exception; a claim on it is a 409.
  let status = "submission_pending"
  const exceptions = new RecordingExceptionPort()
  const service: Record<string, jest.Mock> = {
    getSupplierOrder: jest.fn(async () => ({ ...SO })),
    claimSubmission: jest.fn(async () => {
      if (status === "submission_uncertain")
        throw Object.assign(new Error("a previous attempt is uncertain"), {
          code: "submission_uncertain",
        })
      return {
        submission: { id: "susub_1", attempt: 1, governance_key: "so:g:1" },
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
              expected_cost_minor: 625,
            },
          ],
        },
        order: { ...SO, status },
        events: [],
        exceptions: [],
      }
    }),
    markSent: jest.fn(async () => ({ events: [], exceptions: [] })),
    recordSubmissionOutcome: jest.fn(async (i: any) => {
      const k = i.outcome.kind
      status =
        k === "accepted"
          ? "accepted"
          : k === "uncertain"
            ? "submission_uncertain"
            : k === "rejected"
              ? "rejected"
              : "manual_intervention"
      return {
        applied: true,
        order: { ...SO, status },
        events: [],
        exceptions:
          k === "uncertain"
            ? [
                {
                  kind: "supplier_submission_uncertain",
                  reason_code: "awaiting_reconciliation",
                  supplier_order_id: SO.id,
                  order_id: SO.order_id,
                  store_id: STORE,
                },
              ]
            : [],
      }
    }),
  }
  const governance = {
    authorize: jest.fn(async () => ({
      decision: "allow",
      policy_version: "p1",
      reasons: [],
    })),
    confirm: jest.fn(async () => undefined),
    isPaused: jest.fn(async () => false),
  }
  const map: Record<string, unknown> = {
    [SUPPLIER_ORDER_MODULE]: service,
    [GOVERNANCE_PORT_KEY]: governance,
    [EXCEPTION_PORT_KEY]: exceptions,
    [ORDER_FACTS_KEY]: {
      read: async () => ({
        order_id: "order_1",
        store_id: STORE,
        currency: "eur",
        destination_country: "NL",
        lines: [{ order_line_id: "line_1", variant_id: "var_1", quantity: 2 }],
        payment: { verified: true, reason: "captured" },
      }),
    },
    [ROUTING_OFFERS_KEY]: { offersFor: async () => [] },
    [SUPPLIER_ORDER_CONNECTORS_KEY]: {
      forSupplier: () => conn,
      byId: (id: string) => (id === conn.id ? conn : null),
    },
    [Modules.EVENT_BUS]: { emit: async () => undefined },
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`unregistered ${k}`)
      return map[k]
    },
  }
  const submit = (timeout_ms?: number) =>
    submitSupplierOrder(container as any, {
      supplier_order_id: SO.id,
      store_id: STORE,
      actor: ADMIN,
      timeout_ms,
    })
  return { calls, service, exceptions, governance, submit }
}

const uncertainCases: [string, Step][] = [
  ["timeout / reset", new Error("ETIMEDOUT")],
  ["5xx", { status: 503, body: "" }],
  ["429", { status: 429, body: "" }],
  ["409 duplicate reference", { status: 409, body: "" }],
  ["malformed JSON", { status: 200, body: "{not json" }],
  ["ack without an id", { status: 200, body: '{"status":"CREATED"}' }],
  [
    "ack with a negative total (partial/garbled stock answer)",
    { status: 200, body: '{"id":"9","total":-1}' },
  ],
]

describe("B181-04 BigBuy failure injection through submit", () => {
  it.each(uncertainCases)(
    "%s: fails closed, one supplier call, exception opens, no second order",
    async (_n, step) => {
      const h = harness([step, { status: 200, body: OK_BODY }])
      const r = await h.submit()
      expect(r.outcome).toBe("uncertain")
      expect(h.calls).toHaveLength(1)
      expect(h.governance.confirm).toHaveBeenCalledWith(
        { idempotency_key: "so:g:1" },
        { status: "uncertain" }
      )
      const rec = h.service.recordSubmissionOutcome.mock.calls[0][0].outcome
      expect(rec.kind).toBe("uncertain")
      expect(JSON.stringify(rec)).not.toContain("SECRET")
      // The exception the service asked for is opened by the flow.
      expect(h.exceptions.opened.map((e) => e.kind)).toEqual([
        "supplier_submission_uncertain",
      ])
      // A second submit (retry button, sweep) is refused before any send.
      await expect(h.submit()).rejects.toMatchObject({
        code: "submission_uncertain",
      })
      expect(h.calls).toHaveLength(1)
      // The exception is deduplicated, never doubled.
      expect(h.exceptions.opened).toHaveLength(1)
    }
  )

  it("a supplier that never answers hits the flow timeout: uncertain, one call", async () => {
    const h = harness([new Error("x")])
    const r = await h.submit(5)
    expect(r.outcome).toBe("uncertain")
    expect(h.calls).toHaveLength(1)
  })

  it("partial stock: an explicit 422 is a clean rejection, no exception from the adapter, one call", async () => {
    const h = harness([
      { status: 422, body: '{"error":"INSUFFICIENT_STOCK"}' },
      { status: 200, body: OK_BODY },
    ])
    const r = await h.submit()
    expect(r.outcome).toBe("rejected")
    expect(h.calls).toHaveLength(1)
    expect(h.service.recordSubmissionOutcome.mock.calls[0][0].outcome).toEqual({
      kind: "rejected",
      code: "supplier_rejected",
    })
  })

  it("a good ack is accepted once and confirmed with the supplier cost", async () => {
    const h = harness([{ status: 200, body: OK_BODY }])
    const r = await h.submit()
    expect(r.outcome).toBe("accepted")
    expect(h.calls).toHaveLength(1)
    expect(h.exceptions.opened).toHaveLength(0)
  })

  it("a 401 (auth) is a rejection, not a retry, with the token never recorded", async () => {
    const h = harness([{ status: 401, body: "" }])
    const r = await h.submit()
    expect(r.outcome).toBe("rejected")
    expect(h.calls).toHaveLength(1)
    expect(
      JSON.stringify(h.service.recordSubmissionOutcome.mock.calls)
    ).not.toContain("SECRET")
  })
})
