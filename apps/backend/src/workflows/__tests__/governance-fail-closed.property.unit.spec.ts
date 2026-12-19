import { Modules } from "@medusajs/framework/utils"
import fc from "fast-check"
import {
  OPEN,
  badActor,
  fakeGovernance,
  settle,
  thrown,
  unknownEnv,
  type World,
} from "../../lib/governance/__tests__/fail-closed-fixtures"
import { isChannelError } from "../../lib/marketing-channels/errors"
import { MockChannelAdapter } from "../../lib/marketing-channels/mock"
import type { FeedUpload } from "../../lib/marketing-channels/types"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  acEnvironment,
  resolveGovernance,
  type AcEnvironment,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../lib/ops/governance-port"
import { SUPPLIER_ORDER_CONNECTORS_KEY } from "../../lib/supplier-orders/registry"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { executeRefund } from "../post-purchase/flows"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
} from "../post-purchase/sources"
import { submitSupplierOrder } from "../supplier-orders/flows"
import { ORDER_FACTS_KEY, ROUTING_OFFERS_KEY } from "../supplier-orders/sources"

// The post-purchase submission gate (SEC-0915-55, wave 2b) reads order
// payment facts; these properties are about governance alone, so it passes.
jest.mock("../post-purchase/flows", () => ({
  ...jest.requireActual("../post-purchase/flows"),
  assertSupplierSubmissionAllowed: jest.fn(async () => undefined),
}))

/**
 * B33 / AG-015-09: no governed effect runs unless governance allows it.
 *
 * The call sites of supplier_order.submit (connector createOrder),
 * refund.execute (Stripe TEST refund executor) and publication.publish (the
 * channel adapter's uploadFeed) run against the REAL governance service on
 * the scripted transaction of `fakeGovernance`, or against a port that
 * answers anything but `allow` or throws. For every broken input (missing or
 * unknown actor, unknown AC_ENVIRONMENT, missing budget, a query that throws
 * at any point, a non-allow or throwing port) the provider is never called
 * and nothing is committed. Each flow is first run in the open world to show
 * that the provider IS called there (not vacuous).
 *
 * price.apply has no executing call site on main yet (lib/pricing only
 * recommends); it is covered at the policy and service level.
 */

const RUNS = { numRuns: 120 }
const STORE = "store_a"
const ADMIN = { type: "admin" as const, id: "user_admin" }

/** One broken input. `at` is resolved against the flow's query count. */
type Scenario =
  | { kind: "actor"; actor: unknown }
  | { kind: "env"; value: string }
  | { kind: "budget"; accounts: number; limits: boolean }
  | { kind: "throw"; at: number; error: unknown }
  | { kind: "port_answer"; answer: unknown }
  | { kind: "port_throws"; error: unknown }

/** Anything a port could answer that is not an allow. */
const nonAllow: fc.Arbitrary<unknown> = fc.oneof(
  fc.record({
    decision: fc.constant("deny"),
    policy_version: fc.string(),
    reasons: fc.array(fc.string(), { maxLength: 3 }),
  }),
  fc.record({
    decision: fc.constant("require_approval"),
    policy_version: fc.string(),
    reasons: fc.array(fc.string(), { maxLength: 3 }),
    approval_request_id: fc.string(),
  }),
  fc.record({
    decision: fc.oneof(
      fc.constantFrom("ALLOW", "Allow", "allow ", "allowed", "", "yes"),
      fc.string().filter((d) => d !== "allow")
    ),
    policy_version: fc.string(),
    reasons: fc.array(fc.string(), { maxLength: 3 }),
  })
)

/** `fraction` picks the failing query among those the flow makes. */
const scenario = (
  financial: boolean,
  withActor: boolean
): fc.Arbitrary<{ s: Scenario; fraction: number }> =>
  fc.record({
    s: fc.oneof(
      ...[
        ...(withActor
          ? [badActor.map((actor): Scenario => ({ kind: "actor", actor }))]
          : []),
        unknownEnv.map((value): Scenario => ({ kind: "env", value })),
        ...(financial
          ? [
              fc
                .oneof(
                  fc.constant({ accounts: 0, limits: true }),
                  fc
                    .integer({ min: 1, max: 3 })
                    .map((accounts) => ({ accounts, limits: false }))
                )
                .map((b): Scenario => ({ kind: "budget", ...b })),
            ]
          : []),
        thrown.map((error): Scenario => ({ kind: "throw", at: -1, error })),
        nonAllow.map((answer): Scenario => ({ kind: "port_answer", answer })),
        thrown.map((error): Scenario => ({ kind: "port_throws", error })),
      ]
    ),
    fraction: fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
  })

/**
 * Builds the governance port for a scenario. `queries` is the number of
 * queries the open world's authorize makes for this flow.
 */
function governanceFor(
  s: Scenario,
  fraction: number,
  queries: number,
  environment: AcEnvironment
): { port: GovernancePort; committed: () => string[] } {
  if (s.kind === "port_answer")
    return {
      port: {
        authorize: async () => s.answer as Authorization,
        confirm: async () => undefined,
        isPaused: async () => false,
      },
      committed: () => [],
    }
  if (s.kind === "port_throws")
    return {
      port: {
        authorize: async () => {
          throw s.error
        },
        confirm: async () => undefined,
        isPaused: async () => false,
      },
      committed: () => [],
    }
  const world: World =
    s.kind === "budget"
      ? { ...OPEN, accounts: s.accounts, limits: s.limits }
      : s.kind === "throw"
        ? { ...OPEN, throwAt: Math.floor(fraction * queries), error: s.error }
        : OPEN
  const env =
    s.kind === "env" ? acEnvironment({ AC_ENVIRONMENT: s.value }) : environment
  return fakeGovernanceFor(world, env)
}

let actionOf: Parameters<typeof fakeGovernance>[0] = "supplier_order.submit"
function fakeGovernanceFor(world: World, env: AcEnvironment) {
  const { svc, state } = fakeGovernance(actionOf, world, env)
  return {
    port: svc as unknown as GovernancePort,
    committed: () => state.committed,
  }
}

// The order money lock (AG-015-12) runs the refund inside Medusa locking;
// a pass-through lock keeps these properties about governance alone.
const passThroughLocking = {
  execute: async (_key: unknown, fn: () => Promise<unknown>) => fn(),
}

function containerOf(map: Record<string, unknown>) {
  return {
    resolve: (k: string) => {
      if (k === "locking" && !(k in map)) return passThroughLocking
      // Order lock keys look up the order's carts (AG-015-12b): none here.
      if (k === "query" && !(k in map))
        return { graph: async () => ({ data: [] }) }
      if (!(k in map)) throw new Error(`unregistered ${k}`)
      return map[k]
    },
  }
}

// ----- supplier_order.submit -------------------------------------------------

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
  items: [
    {
      id: "suoit_1",
      variant_id: "var_1",
      supplier_variant_ref: "ref-1",
      quantity: 2,
    },
  ],
}

let submissionSeq = 0
function supplierWorld(port: GovernancePort, onCreate: () => void) {
  const createOrder = jest.fn(async () => {
    onCreate()
    return {
      external_order_ref: "SIM-1",
      status: "accepted",
      confirmed_cost_minor: 1300,
      currency: "eur",
      accepted_at: "2026-12-12T00:00:00Z",
    }
  })
  const conn = {
    id: "sim",
    kind: "simulation",
    capabilities: {
      find_by_idempotency_key: true,
      get_order: true,
      get_fulfilments: true,
      get_tracking: true,
    },
    createOrder,
    getOrder: jest.fn(async () => null),
    getFulfilments: jest.fn(async () => []),
    getTracking: jest.fn(async () => []),
  }
  const service = {
    getSupplierOrder: jest.fn(async () => ({ ...SO })),
    claimSubmission: jest.fn(async () => {
      const n = ++submissionSeq
      return {
        submission: {
          id: `susub_${n}`,
          attempt: 1,
          governance_key: `so:suord_1:attempt:${n}`,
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
      }
    }),
    recordGovernanceRefusal: jest.fn(async () => ({
      order: { ...SO, status: "blocked_by_policy" },
      events: [],
      exceptions: [],
    })),
    markSent: jest.fn(async () => ({ events: [], exceptions: [] })),
    // Stop right after the provider call: the property is about the call.
    recordSubmissionOutcome: jest.fn(async () => {
      throw new Error("stop after send")
    }),
  }
  const container = containerOf({
    [SUPPLIER_ORDER_MODULE]: service,
    [GOVERNANCE_PORT_KEY]: port,
    [EXCEPTION_PORT_KEY]: new RecordingExceptionPort(),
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
    [ROUTING_OFFERS_KEY]: {
      offersFor: async () => [
        {
          variant_id: "var_1",
          supplier_id: "sup_1",
          supplier_variant_ref: "ref-1",
          stock_observed_at: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
    },
    [SUPPLIER_ORDER_CONNECTORS_KEY]: {
      forSupplier: () => conn,
      byId: (id: string) => (id === conn.id ? conn : null),
    },
    [Modules.EVENT_BUS]: { emit: async () => undefined },
  })
  return { container, service, createOrder }
}

// ----- refund.execute --------------------------------------------------------

let refundSeq = 0
function refundWorld(port: GovernancePort, onCreate: () => void) {
  const refund = {
    id: `rr_${++refundSeq}`,
    store_id: STORE,
    order_id: "order_1",
    payment_id: "pay_1",
    provider_payment_ref: "pi_test_1",
    amount_minor: 1300,
    currency: "eur",
    reason_code: "customer_return",
    status: "awaiting_approval",
    attempt: 0,
    governance_key: null,
    governance_confirmed_at: null,
  }
  const create = jest.fn(async () => {
    onCreate()
    return { kind: "succeeded", provider_refund_ref: "re_1" }
  })
  const service = {
    getRefund: jest.fn(async () => ({ ...refund })),
    claimGovernanceSeq: jest.fn(async () => 1),
    recordRefundGovernance: jest.fn(async () => ({
      ...refund,
      status: "blocked_by_policy",
    })),
    beginRefundSubmission: jest.fn(async () => ({
      ...refund,
      status: "submitted",
      attempt: 1,
    })),
    recordRefundOutcome: jest.fn(async () => {
      throw new Error("stop after send")
    }),
  }
  const container = containerOf({
    [POST_PURCHASE_MODULE]: service,
    // B139-01 (B163-04): the refund's dispute guard reads the order's chargebacks.
    [FINANCE_LEDGER_MODULE]: { chargebackEntriesForOrders: async () => [] },
    [GOVERNANCE_PORT_KEY]: port,
    [EXCEPTION_PORT_KEY]: new RecordingExceptionPort(),
    [ORDER_PAYMENT_FACTS_KEY]: {
      read: async () => ({
        order_id: "order_1",
        store_id: STORE,
        currency: "eur",
        status: "completed",
        canceled_at: null,
        market: "nl",
        delivered_at: null,
        lines: [],
        // B132-02 re-checks the refund against fresh payment facts before
        // governance; the open world needs the captured payment it refunds.
        payments: [
          {
            payment_id: "pay_1",
            provider_id: "pp_stripe-checkout_stripe-checkout",
            provider_payment_ref: "pi_test_1",
            currency: "eur",
            captured_minor: 1300,
            provider_refunded_minor: 0,
          },
        ],
      }),
    },
    [REFUND_EXECUTOR_KEY]: { create, lookup: jest.fn() },
  })
  return { container, service, create }
}

// ----- publication.publish ---------------------------------------------------

let feedSeq = 0
const feedOf = (): FeedUpload => {
  const n = ++feedSeq
  return {
    feed_id: `feed_${n}`,
    store_id: STORE,
    market: "nl",
    idempotency_key: `feed:feed_${n}:v1`,
    items: [
      {
        variant_id: "var_1",
        title: "Synthetic lamp",
        price_minor: 2499,
        currency: "eur",
        url: "https://shop.example/p/lamp",
      },
    ],
  }
}

/**
 * The caller pattern every flow uses: a throwing port counts as a deny.
 * `actor` has no default on purpose: an `undefined` actor must reach
 * governance as `undefined`.
 */
async function publishFeed(
  port: GovernancePort,
  adapter: MockChannelAdapter,
  feed: FeedUpload,
  actor: unknown
) {
  const request = {
    actor,
    action: "publication.publish",
    store_id: feed.store_id,
    market: feed.market,
    resource: { type: "feed", id: feed.feed_id },
    effect_mode: "simulation",
    params: { feed_id: feed.feed_id, items: feed.items.length },
    data_observed_at: new Date(Date.now() - 30_000).toISOString(),
    idempotency_key: feed.idempotency_key,
  } as AuthorizeRequest
  let authorization: Authorization
  try {
    authorization = await port.authorize(request)
  } catch {
    authorization = {
      decision: "deny",
      policy_version: "unavailable",
      reasons: ["governance_unavailable"],
    }
  }
  return adapter.uploadFeed(feed, { authorization, request })
}

// ----- properties ------------------------------------------------------------

/**
 * Runs a flow once in the open world and returns the number of governance
 * queries made before the provider was called (the throw points to test).
 * Fails if the provider is not called: the properties must not be vacuous.
 */
async function openWorldQueries(
  action: Parameters<typeof fakeGovernance>[0],
  run: (port: GovernancePort, onEffect: () => void) => Promise<unknown>
): Promise<number> {
  const { svc, state } = fakeGovernance(action, OPEN, "staging")
  let atEffect = -1
  await settle(
    run(svc as unknown as GovernancePort, () => {
      atEffect = state.calls
    })
  )
  expect(atEffect).toBeGreaterThan(0)
  expect(state.committed).toContain('insert into "authorization_decision"')
  return atEffect
}

const submit = (port: GovernancePort, onEffect: () => void, actor: unknown) => {
  const w = supplierWorld(port, onEffect)
  return {
    w,
    run: submitSupplierOrder(w.container, {
      supplier_order_id: SO.id,
      store_id: STORE,
      actor: actor as never,
    }),
  }
}
const refund = (port: GovernancePort, onEffect: () => void, actor: unknown) => {
  const w = refundWorld(port, onEffect)
  return {
    w,
    run: executeRefund(w.container, {
      refund_request_id: "rr_x",
      store_id: STORE,
      actor: actor as never,
    }),
  }
}

describe("governed effects never run without allow (B33)", () => {
  describe("supplier_order.submit", () => {
    let queries = 0
    beforeAll(async () => {
      actionOf = "supplier_order.submit"
      queries = await openWorldQueries(
        actionOf,
        (p, on) => submit(p, on, ADMIN).run
      )
    })

    it("the connector is never called", async () => {
      actionOf = "supplier_order.submit"
      await fc.assert(
        fc.asyncProperty(scenario(true, true), async ({ s, fraction }) => {
          const g = governanceFor(s, fraction, queries, "staging")
          const { w, run } = submit(
            g.port,
            () => undefined,
            s.kind === "actor" ? s.actor : ADMIN
          )
          const r = await settle(run)
          expect(r.ok).toBe(false)
          expect(w.createOrder).not.toHaveBeenCalled()
          expect(w.service.markSent).not.toHaveBeenCalled()
          expect(g.committed()).toEqual([])
        }),
        RUNS
      )
    })
  })

  describe("refund.execute", () => {
    let queries = 0
    beforeAll(async () => {
      actionOf = "refund.execute"
      queries = await openWorldQueries(
        actionOf,
        (p, on) => refund(p, on, ADMIN).run
      )
    })

    it("the refund executor is never called", async () => {
      actionOf = "refund.execute"
      await fc.assert(
        fc.asyncProperty(scenario(true, true), async ({ s, fraction }) => {
          const g = governanceFor(s, fraction, queries, "staging")
          const { w, run } = refund(
            g.port,
            () => undefined,
            s.kind === "actor" ? s.actor : ADMIN
          )
          const r = await settle(run)
          expect(r.ok).toBe(false)
          expect(w.create).not.toHaveBeenCalled()
          expect(w.service.beginRefundSubmission).not.toHaveBeenCalled()
          expect(g.committed()).toEqual([])
        }),
        RUNS
      )
    })
  })

  describe("publication.publish", () => {
    let queries = 0
    beforeAll(async () => {
      actionOf = "publication.publish"
      queries = await openWorldQueries(actionOf, async (p, on) => {
        const ack = await publishFeed(
          p,
          new MockChannelAdapter("product_feed"),
          feedOf(),
          ADMIN
        )
        expect(ack.deduplicated).toBe(false)
        on()
      })
    })

    it("the feed is never uploaded", async () => {
      actionOf = "publication.publish"
      await fc.assert(
        fc.asyncProperty(scenario(false, true), async ({ s, fraction }) => {
          const g = governanceFor(s, fraction, queries, "staging")
          const adapter = new MockChannelAdapter("product_feed")
          const feed = feedOf()
          const r = await settle(
            publishFeed(
              g.port,
              adapter,
              feed,
              s.kind === "actor" ? s.actor : ADMIN
            )
          )
          expect(r.ok).toBe(false)
          if (!r.ok) {
            expect(isChannelError(r.error)).toBe(true)
            expect(r.error).toMatchObject({ outcome: "definitely_not_sent" })
          }
          expect(g.committed()).toEqual([])
          // The provider holds nothing for the key: an allowed upload of the
          // same feed is the first one, not a deduplicated repeat.
          const again = await publishFeed(
            fakeGovernanceFor(OPEN, "staging").port,
            adapter,
            feed,
            ADMIN
          )
          expect(again.deduplicated).toBe(false)
        }),
        RUNS
      )
    })
  })
})

// Keeps resolveGovernance in the import graph: the flows resolve the port
// through it, and a container without one must fall back to deny-all.
it("a container without governance resolves to deny-all", async () => {
  const port = resolveGovernance(containerOf({}))
  const out = await port.authorize({} as AuthorizeRequest)
  expect(out.decision).toBe("deny")
})
