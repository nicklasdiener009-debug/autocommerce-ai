import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { AC_NOTIFICATIONS_MODULE } from ".."
import {
  detectUnreconciledPayments,
  unreconciledThresholdSeconds,
} from "../detection"

/**
 * R-032 (PROMPT-004 AG-004-02): reconciliation detection paths that the
 * fairness suite (detection.unit.spec.ts) does not reach: Medusa-recorded
 * captures, sessions that already have an order or no cart, Stripe being
 * unavailable or not configured, binding mismatches, and the page cap.
 */

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0)
const MIN = 60_000

type Row = {
  id: string
  created: number
  capturedAt?: number
  cart?: string | null
  order?: boolean
  cs?: string | null
}

function stripeSession(id: string, over: Record<string, any> = {}) {
  return {
    id: `cs_${id}`,
    livemode: false,
    currency: "eur",
    mode: "payment",
    amount_total: 1000,
    metadata: { session_id: id, amount_cents: "1000" },
    status: "complete",
    payment_status: "paid",
    created: Math.floor((T0 - 30 * MIN) / 1000),
    payment_intent: {
      id: "pi_1",
      status: "succeeded",
      created: Math.floor((T0 - 30 * MIN) / 1000),
    },
    ...over,
  }
}

function world(
  rows: Row[],
  opts: { alreadyAlerted?: string[]; checks?: any[] } = {}
) {
  const graphCalls: any[] = []
  const recorded: any[] = []
  const logs: string[] = []
  const alerts: string[] = []
  const query = {
    graph: async (c: any) => {
      graphCalls.push(c.entity)
      switch (c.entity) {
        case "payment_session": {
          const { skip = 0, take = 500 } = c.pagination ?? {}
          return {
            data: rows.slice(skip, skip + take).map((r) => ({
              id: r.id,
              created_at: new Date(r.created),
              payment_collection_id: `pc_${r.id}`,
              data:
                r.cs === null
                  ? {}
                  : {
                      checkout_session_id: r.cs ?? `cs_${r.id}`,
                      amount_cents: 1000,
                    },
              payment: r.capturedAt
                ? { captured_at: new Date(r.capturedAt) }
                : null,
            })),
          }
        }
        case "cart_payment_collection":
          return {
            data: rows
              .filter(
                (r) =>
                  r.cart !== null &&
                  c.filters.payment_collection_id.includes(`pc_${r.id}`)
              )
              .map((r) => ({
                payment_collection_id: `pc_${r.id}`,
                cart_id: r.cart ?? `cart_${r.id}`,
              })),
          }
        case "order_cart":
          return {
            data: rows
              .filter(
                (r) =>
                  r.order &&
                  c.filters.cart_id.includes(r.cart ?? `cart_${r.id}`)
              )
              .map((r) => ({ cart_id: r.cart ?? `cart_${r.id}` })),
          }
        default:
          throw new Error(c.entity)
      }
    },
  }
  const store = {
    listNotificationDispatches: async () =>
      (opts.alreadyAlerted ?? []).map((id) => ({ subject_id: id })),
    listPaymentChecks: async () => opts.checks ?? [],
    recordPaymentCheck: async (id: string, outcome: string, final: boolean) => {
      recorded.push({ id, outcome, final })
    },
  }
  const logger = { info() {}, warn: (m: string) => logs.push(m), error() {} }
  const container = {
    resolve: (k: string) =>
      k === ContainerRegistrationKeys.QUERY
        ? query
        : k === AC_NOTIFICATIONS_MODULE
          ? store
          : logger,
  } as any
  const alert = async (_c: unknown, id: string) => {
    alerts.push(id)
    return "sent"
  }
  return { container, graphCalls, recorded, logs, alerts, alert }
}

describe("unreconciledThresholdSeconds", () => {
  it.each([
    [undefined, 600],
    ["", 600],
    ["abc", 600],
    ["3", 180],
    ["0", 0],
    ["-5", 0],
  ])("PAYMENT_UNRECONCILED_MINUTES=%p gives %p seconds", (raw, secs) => {
    const env: NodeJS.ProcessEnv =
      raw === undefined ? {} : { PAYMENT_UNRECONCILED_MINUTES: raw }
    expect(unreconciledThresholdSeconds(env)).toBe(secs)
  })
})

describe("unreconciled detection paths", () => {
  beforeEach(() => {
    process.env.PAYMENT_UNRECONCILED_MINUTES = "10"
  })

  it("does nothing more when there are no recent sessions", async () => {
    const w = world([])
    const lookup = jest.fn()
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual([])
    expect(w.graphCalls).toEqual(["payment_session"])
    expect(lookup).not.toHaveBeenCalled()
  })

  it("ignores sessions without a cart, and carts that already have an order", async () => {
    const w = world([
      { id: "payses_nocart", created: T0 - 60 * MIN, cart: null },
      {
        id: "payses_ordered",
        created: T0 - 60 * MIN,
        order: true,
        capturedAt: T0 - 50 * MIN,
      },
    ])
    const lookup = jest.fn()
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual([])
    expect(lookup).not.toHaveBeenCalled()
    expect(w.alerts).toEqual([])
  })

  it("skips the order lookup when no session has a cart", async () => {
    const w = world([
      { id: "payses_nocart", created: T0 - 60 * MIN, cart: null },
    ])
    await detectUnreconciledPayments(w.container, T0, jest.fn(), w.alert)
    expect(w.graphCalls).toEqual(["payment_session", "cart_payment_collection"])
  })

  it("alerts a capture Medusa recorded once it passes the threshold, without asking Stripe", async () => {
    const w = world([
      { id: "payses_old", created: T0 - 60 * MIN, capturedAt: T0 - 11 * MIN },
      { id: "payses_new", created: T0 - 60 * MIN, capturedAt: T0 - 5 * MIN },
    ])
    const lookup = jest.fn()
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual(["payses_old"])
    expect(lookup).not.toHaveBeenCalled()
  })

  it("never alerts a session twice once its dispatch row exists", async () => {
    const w = world(
      [{ id: "payses_1", created: T0 - 60 * MIN, capturedAt: T0 - 50 * MIN }],
      {
        alreadyAlerted: ["payses_1"],
      }
    )
    expect(
      await detectUnreconciledPayments(w.container, T0, jest.fn(), w.alert)
    ).toEqual([])
    expect(w.alerts).toEqual([])
  })

  it("does not report a duplicate alert as new", async () => {
    const w = world([
      { id: "payses_1", created: T0 - 60 * MIN, capturedAt: T0 - 50 * MIN },
    ])
    const dup = async () => "duplicate"
    expect(
      await detectUnreconciledPayments(w.container, T0, jest.fn(), dup)
    ).toEqual([])
  })

  it("does not look up a session without a Checkout Session id", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN, cs: null }])
    const lookup = jest.fn()
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(lookup).not.toHaveBeenCalled()
  })

  it("without Stripe configured, only Medusa-recorded captures are alerted", async () => {
    const w = world([
      { id: "payses_cap", created: T0 - 60 * MIN, capturedAt: T0 - 30 * MIN },
      { id: "payses_pending", created: T0 - 60 * MIN },
    ])
    expect(
      await detectUnreconciledPayments(w.container, T0, null, w.alert)
    ).toEqual(["payses_cap"])
    expect(w.recorded).toEqual([])
  })

  it("the default lookup is null when no TEST key is set", async () => {
    const prev = process.env.STRIPE_TEST_SECRET_KEY
    delete process.env.STRIPE_TEST_SECRET_KEY
    try {
      const w = world([{ id: "payses_pending", created: T0 - 60 * MIN }])
      expect(
        await detectUnreconciledPayments(w.container, T0, undefined, w.alert)
      ).toEqual([])
      expect(w.recorded).toEqual([])
    } finally {
      if (prev !== undefined) process.env.STRIPE_TEST_SECRET_KEY = prev
    }
  })

  it("Stripe unavailable: nothing is recorded, so the next run looks again", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN }])
    const lookup = jest.fn(async () => {
      throw new Error("ECONNRESET")
    })
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual([])
    expect(w.recorded).toEqual([])
    await detectUnreconciledPayments(w.container, T0 + 5 * MIN, lookup, w.alert)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it("a paid Stripe session with no Medusa capture is alerted and then marked final", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN }])
    const lookup = async () => stripeSession("payses_1")
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual(["payses_1"])
    expect(w.recorded).toEqual([
      { id: "payses_1", outcome: "captured", final: false },
      { id: "payses_1", outcome: "captured", final: true },
    ])
  })

  it.each([
    [
      "metadata for another payment session",
      { metadata: { session_id: "payses_other", amount_cents: "1000" } },
    ],
    [
      "a different bound amount",
      { metadata: { session_id: "payses_1", amount_cents: "999" } },
    ],
    ["a live-mode session", { livemode: true }],
    ["another currency", { currency: "usd" }],
  ])(
    "a Checkout Session with %s is final 'error' and never alerted",
    async (_l, over) => {
      const w = world([{ id: "payses_1", created: T0 - 60 * MIN }])
      const lookup = async () => stripeSession("payses_1", over)
      expect(
        await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
      ).toEqual([])
      expect(w.recorded).toEqual([
        { id: "payses_1", outcome: "error", final: true },
      ])
    }
  )

  it("an expired session is final 'canceled'; an open one is re-checked later", async () => {
    const w = world([
      { id: "payses_exp", created: T0 - 60 * MIN },
      { id: "payses_open", created: T0 - 50 * MIN },
    ])
    const lookup = async (id: string) =>
      id === "cs_payses_exp"
        ? stripeSession("payses_exp", {
            status: "expired",
            payment_status: "unpaid",
          })
        : stripeSession("payses_open", {
            status: "open",
            payment_status: "unpaid",
          })
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(w.recorded).toEqual([
      { id: "payses_exp", outcome: "canceled", final: true },
      { id: "payses_open", outcome: "pending", final: false },
    ])
  })

  it("a paid session without a timestamp is alerted (no threshold to wait for)", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN }])
    const lookup = async () =>
      stripeSession("payses_1", { created: undefined, payment_intent: "pi_1" })
    expect(
      await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    ).toEqual(["payses_1"])
  })

  it("re-checks a never-counted check row after the first backoff", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN }], {
      checks: [
        {
          id: "payses_1",
          final: false,
          checked_at: new Date(T0 - 6 * MIN),
          checks: null,
        },
      ],
    })
    const lookup = jest.fn(async () =>
      stripeSession("payses_1", { status: "open", payment_status: "unpaid" })
    )
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it("orders equal re-check times by session age", async () => {
    const checked = new Date(T0 - 30 * MIN)
    const w = world(
      [
        { id: "payses_b", created: T0 - 40 * MIN },
        { id: "payses_a", created: T0 - 50 * MIN },
      ],
      {
        checks: [
          { id: "payses_a", final: false, checked_at: checked, checks: 1 },
          { id: "payses_b", final: false, checked_at: checked, checks: 1 },
        ],
      }
    )
    const seen: string[] = []
    const lookup = async (id: string) => {
      seen.push(id)
      return stripeSession(id.slice(3), {
        status: "open",
        payment_status: "unpaid",
      })
    }
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(seen).toEqual(["cs_payses_a", "cs_payses_b"])
  })

  it("warns when the page cap truncates the scan", async () => {
    const rows: Row[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `payses_${i}`,
      created: T0 - 60 * MIN,
      order: true,
    }))
    const w = world(rows)
    await detectUnreconciledPayments(w.container, T0, jest.fn(), w.alert)
    expect(w.logs).toEqual([
      "[notifications] detection.truncated sessions=5000",
    ])
    expect(w.graphCalls.filter((e) => e === "payment_session")).toHaveLength(10)
  })

  it("a session Stripe already showed as final is never looked up again", async () => {
    const w = world([{ id: "payses_1", created: T0 - 60 * MIN }], {
      checks: [
        {
          id: "payses_1",
          final: true,
          outcome: "canceled",
          checked_at: new Date(T0 - 60 * MIN),
          checks: 1,
        },
      ],
    })
    const lookup = jest.fn()
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(lookup).not.toHaveBeenCalled()
  })

  it("never-checked sessions are looked up before due re-checks, whatever their age", async () => {
    const w = world(
      [
        { id: "payses_old", created: T0 - 50 * MIN },
        { id: "payses_new", created: T0 - 20 * MIN },
      ],
      {
        checks: [
          {
            id: "payses_old",
            final: false,
            checked_at: new Date(T0 - 30 * MIN),
            checks: 1,
          },
        ],
      }
    )
    const seen: string[] = []
    const lookup = async (id: string) => {
      seen.push(id)
      return stripeSession(id.slice(3), {
        status: "open",
        payment_status: "unpaid",
      })
    }
    await detectUnreconciledPayments(w.container, T0, lookup, w.alert)
    expect(seen).toEqual(["cs_payses_new", "cs_payses_old"])
  })
})
