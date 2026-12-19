import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { AC_NOTIFICATIONS_MODULE } from ".."
import {
  alertUnreconciled,
  dispatchDeps,
  pauseExpiredException,
  hardBouncedException,
  mailFailedException,
  isCapturedOrder,
  messagePauseCheck,
  prepareOpsUnreconciled,
  prepareOrderConfirmation,
  sendCustomerMail,
  sendOrderConfirmation,
} from "../container"
import { OPS_PAYMENT_UNRECONCILED, ORDER_CONFIRMATION } from "../templates"
import { RecordingExceptionPort } from "../../../lib/ops/exception-port"

/**
 * R-032 (PROMPT-004 AG-004-02): the Medusa wiring of the notification
 * dispatcher. Medusa's query, the dispatch store and the Notification Module
 * are in-memory fakes; what is asserted is who gets an email, with which
 * content, and that only a stripe-checkout capture counts as paid.
 */

const PROVIDER = "pp_stripe-checkout_stripe-checkout"

function paidOrder(over: Record<string, unknown> = {}) {
  return {
    id: "order_1",
    display_id: 42,
    email: "guest@example.com",
    locale: null,
    currency_code: "eur",
    subtotal: { numeric: 20 },
    shipping_total: 4.95,
    tax_total: "3.47",
    total: { numeric: 24.95 },
    shipping_address: { country_code: "de" },
    items: [
      {
        title: "Mug",
        variant_title: "Blue",
        quantity: 2,
        unit_price: { numeric: 10 },
        total: 20,
      },
    ],
    payment_collections: [
      {
        status: "completed",
        payments: [
          { provider_id: PROVIDER, captured_at: "2026-11-27T10:00:00Z" },
        ],
      },
    ],
    ...over,
  }
}

function fakeQuery(tables: Record<string, any[]>) {
  const calls: any[] = []
  return {
    calls,
    graph: async (c: any) => {
      calls.push(c)
      return { data: tables[c.entity] ?? [] }
    },
  }
}

describe("isCapturedOrder", () => {
  it("counts only a completed collection with a captured stripe-checkout payment", () => {
    expect(isCapturedOrder(paidOrder())).toBe(true)
    expect(isCapturedOrder(null)).toBe(false)
    expect(isCapturedOrder({})).toBe(false)
    expect(
      isCapturedOrder(
        paidOrder({
          payment_collections: [
            {
              status: "authorized",
              payments: [{ provider_id: PROVIDER, captured_at: "x" }],
            },
          ],
        })
      )
    ).toBe(false)
    expect(
      isCapturedOrder(
        paidOrder({
          payment_collections: [
            {
              status: "completed",
              payments: [
                { provider_id: "pp_system_default", captured_at: "x" },
              ],
            },
          ],
        })
      )
    ).toBe(false)
    expect(
      isCapturedOrder(
        paidOrder({
          payment_collections: [
            {
              status: "completed",
              payments: [{ provider_id: PROVIDER, captured_at: null }],
            },
          ],
        })
      )
    ).toBe(false)
    expect(
      isCapturedOrder(
        paidOrder({ payment_collections: [{ status: "completed" }] })
      )
    ).toBe(false)
  })
})

describe("prepareOrderConfirmation", () => {
  it("builds the email from Medusa state, with BigNumber-like and string amounts", async () => {
    const q = fakeQuery({ order: [paidOrder()] })
    const p = await prepareOrderConfirmation(q, "order_1")
    expect(p).toEqual({
      kind: "ready",
      to: "guest@example.com",
      pause: { action: "customer_message.send", sales_channel_id: null },
      data: {
        locale: "de-DE",
        display_id: 42,
        currency_code: "eur",
        items: [
          {
            title: "Mug",
            variant_title: "Blue",
            quantity: 2,
            unit_price: 10,
            total: 20,
          },
        ],
        subtotal: 20,
        shipping_total: 4.95,
        tax_total: 3.47,
        total: 24.95,
      },
    })
    expect(q.calls[0].filters).toEqual({ id: "order_1" })
  })

  it("defaults missing fields instead of sending garbage", async () => {
    const q = fakeQuery({
      order: [
        paidOrder({
          currency_code: undefined,
          total: "not-a-number",
          shipping_address: undefined,
          locale: "nl-NL",
          items: [{ quantity: undefined }],
        }),
      ],
    })
    const p: any = await prepareOrderConfirmation(q, "order_1")
    expect(p.data).toMatchObject({
      locale: "nl-NL",
      currency_code: "eur",
      total: 0,
      items: [{ title: "", variant_title: null, quantity: 0 }],
    })
    const none: any = await prepareOrderConfirmation(
      fakeQuery({ order: [paidOrder({ items: undefined })] }),
      "order_1"
    )
    expect(none.data.items).toEqual([])
  })

  it("skips an unknown order and waits on an unpaid one", async () => {
    expect(await prepareOrderConfirmation(fakeQuery({}), "order_x")).toEqual({
      kind: "skip",
      reason: "order_not_found",
    })
    expect(
      await prepareOrderConfirmation(
        fakeQuery({ order: [paidOrder({ payment_collections: [] })] }),
        "order_1"
      )
    ).toEqual({ kind: "not_ready", reason: "not_paid" })
  })

  it.each([
    undefined,
    42,
    "",
    "no-at-sign",
    "a@b",
    "x <evil@example.com>",
    "a,b@example.com",
  ])("never sends to an invalid recipient %p", async (email) => {
    const q = fakeQuery({ order: [paidOrder({ email })] })
    expect(await prepareOrderConfirmation(q, "order_1")).toEqual({
      kind: "skip",
      reason: "invalid_recipient",
    })
  })
})

describe("prepareOpsUnreconciled", () => {
  const env = { NOTIFY_OPERATOR_EMAIL: "ops@example.com" }
  const session = {
    id: "payses_1",
    amount: { numeric: 24.95 },
    currency_code: "eur",
    payment_collection_id: "pay_col_1",
    payment: { id: "pay_1", captured_at: "2026-11-27T10:00:00Z" },
  }

  it("needs a valid operator address before reading anything", async () => {
    for (const e of [
      {},
      { NOTIFY_OPERATOR_EMAIL: "" },
      { NOTIFY_OPERATOR_EMAIL: "ops" },
    ]) {
      const q = fakeQuery({})
      expect(await prepareOpsUnreconciled(q, "payses_1", e)).toEqual({
        kind: "skip",
        reason: "no_operator_address",
      })
      expect(q.calls).toHaveLength(0)
    }
  })

  it("skips when the session or its cart is gone", async () => {
    expect(
      await prepareOpsUnreconciled(fakeQuery({}), "payses_1", env)
    ).toEqual({
      kind: "skip",
      reason: "session_not_found",
    })
    expect(
      await prepareOpsUnreconciled(
        fakeQuery({ payment_session: [session] }),
        "payses_1",
        env
      )
    ).toEqual({ kind: "skip", reason: "cart_not_found" })
  })

  it("B171-01: a deleted (replaced) paid session is still alerted, with the cart from the start binding", async () => {
    const q = fakeQuery({})
    const p: any = await prepareOpsUnreconciled(
      q,
      "payses_gone",
      env,
      async (id) => (id === "payses_gone" ? "cart_1" : null)
    )
    expect(p).toEqual({
      kind: "ready",
      to: "ops@example.com",
      data: {
        cart_id: "cart_1",
        payment_session_id: "payses_gone",
        payment_id: null,
        captured_at: null,
        amount: null,
        currency_code: null,
        source: "worker",
      },
    })
    // No binding for it either: skipped as before.
    expect(
      await prepareOpsUnreconciled(q, "payses_x", env, async () => null)
    ).toEqual({ kind: "skip", reason: "session_not_found" })
  })

  it("IR-W2-231 M1: a replaced session is alerted when the cart's order was paid by another session", async () => {
    const order = (psId: string) => [
      {
        id: "order_1",
        payment_collections: [{ payments: [{ payment_session_id: psId }] }],
      },
    ]
    const deleted = { ...session, deleted_at: "2026-11-27T10:01:00Z" }
    const tables = (o: any[]) => ({
      payment_session: [deleted],
      cart_payment_collection: [{ cart_id: "cart_1" }],
      order_cart: [{ order_id: "order_1" }],
      order: o,
    })
    const p: any = await prepareOpsUnreconciled(
      fakeQuery(tables(order("payses_2"))),
      "payses_1",
      env
    )
    expect(p.kind).toBe("ready")
    expect(p.data).toMatchObject({
      cart_id: "cart_1",
      payment_session_id: "payses_1",
    })
    // The order's payment is this same session: reconciled.
    expect(
      await prepareOpsUnreconciled(
        fakeQuery(tables(order("payses_1"))),
        "payses_1",
        env
      )
    ).toEqual({ kind: "skip", reason: "reconciled" })
    // Hard-deleted (gone) session, order paid by another session: alerted.
    const gone: any = await prepareOpsUnreconciled(
      fakeQuery({
        order_cart: [{ order_id: "order_1" }],
        order: order("payses_2"),
      }),
      "payses_gone",
      env,
      async () => "cart_1"
    )
    expect(gone.kind).toBe("ready")
    // Gone, order paid by this session: reconciled.
    expect(
      await prepareOpsUnreconciled(
        fakeQuery({
          order_cart: [{ order_id: "order_1" }],
          order: order("payses_gone"),
        }),
        "payses_gone",
        env,
        async () => "cart_1"
      )
    ).toEqual({ kind: "skip", reason: "reconciled" })
  })

  it("skips a payment that was reconciled meanwhile (the cart now has an order)", async () => {
    const q = fakeQuery({
      payment_session: [session],
      cart_payment_collection: [{ cart_id: "cart_1" }],
      order_cart: [{ order_id: "order_1" }],
    })
    expect(await prepareOpsUnreconciled(q, "payses_1", env)).toEqual({
      kind: "skip",
      reason: "reconciled",
    })
    expect(q.calls.map((c) => c.filters)).toEqual([
      { id: "payses_1" },
      { payment_collection_id: "pay_col_1" },
      { cart_id: "cart_1" },
    ])
  })

  it("alerts the operator with identifiers and amounts only", async () => {
    const q = fakeQuery({
      payment_session: [session],
      cart_payment_collection: [{ cart_id: "cart_1" }],
    })
    expect(await prepareOpsUnreconciled(q, "payses_1", env)).toEqual({
      kind: "ready",
      to: "ops@example.com",
      data: {
        cart_id: "cart_1",
        payment_session_id: "payses_1",
        payment_id: "pay_1",
        captured_at: "2026-11-27T10:00:00.000Z",
        amount: 24.95,
        currency_code: "eur",
        source: "worker",
      },
    })
  })

  it("reports an uncaptured session (Stripe paid, Medusa pending) with nulls", async () => {
    const q = fakeQuery({
      payment_session: [{ id: "payses_1", payment_collection_id: "pay_col_1" }],
      cart_payment_collection: [{ cart_id: "cart_1" }],
    })
    const p: any = await prepareOpsUnreconciled(q, "payses_1", env)
    expect(p.data).toMatchObject({
      payment_id: null,
      captured_at: null,
      amount: null,
      currency_code: null,
    })
  })
})

function fakeContainer(
  over: {
    created?: any
    createThrows?: boolean
    tables?: Record<string, any[]>
    paused?: boolean
    governance?: unknown
    storeLaunch?: unknown
    exceptions?: unknown
  } = {}
) {
  const q = fakeQuery(over.tables ?? {})
  const logs: string[] = []
  const notifications: any[] = []
  const rows = new Map<string, any>()
  let seq = 0
  const store = {
    ensureDispatch: jest.fn(async (t: string, s: string) => {
      const key = `${t}|${s}`
      if (rows.has(key)) {
        return { id: rows.get(key).id, created: false }
      }
      const row = {
        id: `ndsp_${++seq}`,
        template: t,
        subject_id: s,
        status: "pending",
        attempts: 0,
      }
      rows.set(key, row)
      return { id: row.id, created: true }
    }),
    claim: jest.fn(async (id: string) => {
      const row = [...rows.values()].find((r) => r.id === id)
      if (!row || row.status !== "pending") {
        return null
      }
      row.status = "sending"
      row.attempts += 1
      return { ...row }
    }),
    listDueIds: jest.fn(async () => []),
    markSent: jest.fn(async () => true),
    markRetry: jest.fn(async () => true),
    markFinal: jest.fn(async () => true),
    markDeferred: jest.fn(async () => true),
  }
  const pauseScopes: unknown[] = []
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: q,
    [AC_NOTIFICATIONS_MODULE]: store,
    governance:
      "governance" in over
        ? over.governance
        : {
            authorize: async () => ({ decision: "deny" }),
            confirm: async () => undefined,
            isPaused: async (scope: unknown) => {
              pauseScopes.push(scope)
              return over.paused ?? false
            },
          },
    ops_exception: over.exceptions,
    store_launch:
      "storeLaunch" in over
        ? over.storeLaunch
        : {
            findStoreByChannel: async (id: string) =>
              id === "sc_store" ? { id: "store_1" } : null,
          },
    [Modules.NOTIFICATION]: {
      createNotifications: async (n: any) => {
        notifications.push(n)
        if (over.createThrows) {
          throw new Error("ac-mail:ETIMEDOUT")
        }
        return over.created === undefined
          ? { status: "success", external_id: "<m@test>" }
          : over.created
      },
    },
    [ContainerRegistrationKeys.LOGGER]: {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
    },
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in registry)) throw new Error(`not registered: ${k}`)
      return registry[k]
    },
  } as any
  return { container, q, logs, notifications, store, pauseScopes }
}

describe("dispatchDeps", () => {
  it("routes each template to its builder and skips unknown ones", async () => {
    const c = fakeContainer({ tables: { order: [paidOrder()] } })
    const deps = dispatchDeps(c.container)
    expect((await deps.prepare(ORDER_CONFIRMATION, "order_1")).kind).toBe(
      "ready"
    )
    const prev = process.env.NOTIFY_OPERATOR_EMAIL
    delete process.env.NOTIFY_OPERATOR_EMAIL
    try {
      expect(await deps.prepare(OPS_PAYMENT_UNRECONCILED, "payses_1")).toEqual({
        kind: "skip",
        reason: "no_operator_address",
      })
    } finally {
      if (prev !== undefined) process.env.NOTIFY_OPERATOR_EMAIL = prev
    }
    expect(await deps.prepare("marketing-blast", "x")).toEqual({
      kind: "skip",
      reason: "unknown_template",
    })
  })

  it("sends on the email channel with the per-attempt idempotency key", async () => {
    const c = fakeContainer()
    const res = await dispatchDeps(c.container).send({
      to: "guest@example.com",
      template: ORDER_CONFIRMATION,
      data: { a: 1 },
      idempotency_key: "order-confirmation:order_1:1",
    })
    expect(res).toEqual({ external_id: "<m@test>" })
    expect(c.notifications).toEqual([
      {
        to: "guest@example.com",
        channel: "email",
        template: ORDER_CONFIRMATION,
        data: { a: 1 },
        idempotency_key: "order-confirmation:order_1:1",
      },
    ])
  })

  it.each([
    ["a pending record", { status: "pending" }],
    ["a failed record", { status: "failure" }],
    ["no record (key already used)", null],
  ])("treats %s as not sent", async (_l, created) => {
    const c = fakeContainer({ created })
    await expect(
      dispatchDeps(c.container).send({
        to: "g@example.com",
        template: "t",
        data: {},
        idempotency_key: "k",
      })
    ).rejects.toThrow("ac-mail:not_confirmed")
  })

  it("a success without an external id records null", async () => {
    const c = fakeContainer({ created: { status: "success" } })
    expect(
      await dispatchDeps(c.container).send({
        to: "g@example.com",
        template: "t",
        data: {},
        idempotency_key: "k",
      })
    ).toEqual({ external_id: null })
  })

  it("delegates every store call to the notifications module", async () => {
    const c = fakeContainer()
    const s = dispatchDeps(c.container).store
    const at = new Date(0)
    await s.listDueIds(5)
    await s.markSent("ndsp_1", 1, "<x>")
    await s.markRetry("ndsp_1", 1, "r", at)
    await s.markFinal("ndsp_1", 1, "failed", "r")
    await s.claim("ndsp_1", 120)
    expect(c.store.listDueIds).toHaveBeenCalledWith(5)
    expect(c.store.markSent).toHaveBeenCalledWith("ndsp_1", 1, "<x>")
    expect(c.store.markRetry).toHaveBeenCalledWith("ndsp_1", 1, "r", at)
    expect(c.store.markFinal).toHaveBeenCalledWith("ndsp_1", 1, "failed", "r")
    expect(c.store.claim).toHaveBeenCalledWith("ndsp_1", 120)
  })
})

describe("sendOrderConfirmation", () => {
  it("sends a paid order once; a duplicate order.placed sends nothing", async () => {
    const c = fakeContainer({ tables: { order: [paidOrder()] } })
    expect(await sendOrderConfirmation(c.container, "order_1")).toBe("sent")
    expect(await sendOrderConfirmation(c.container, "order_1")).toBe(
      "duplicate"
    )
    expect(c.notifications).toHaveLength(1)
    expect(c.notifications[0].to).toBe("guest@example.com")
  })

  it("a provider failure never throws into the order flow", async () => {
    const c = fakeContainer({
      tables: { order: [paidOrder()] },
      createThrows: true,
    })
    await expect(sendOrderConfirmation(c.container, "order_1")).resolves.toBe(
      "retry"
    )
  })
})

describe("alertUnreconciled", () => {
  it.each([
    "",
    "cart_1",
    "payses_",
    "payses_1; drop",
    `payses_${"a".repeat(61)}`,
  ])("ignores a malformed payment session id %p", async (id) => {
    const c = fakeContainer()
    expect(await alertUnreconciled(c.container, id, "event")).toBe("skipped")
    expect(c.store.ensureDispatch).not.toHaveBeenCalled()
  })

  it("warns once per session and stays quiet on the duplicate", async () => {
    const c = fakeContainer()
    const prev = process.env.NOTIFY_OPERATOR_EMAIL
    delete process.env.NOTIFY_OPERATOR_EMAIL
    try {
      expect(await alertUnreconciled(c.container, "payses_1", "event")).toBe(
        "skipped"
      )
      expect(await alertUnreconciled(c.container, "payses_1", "job")).toBe(
        "duplicate"
      )
    } finally {
      if (prev !== undefined) process.env.NOTIFY_OPERATOR_EMAIL = prev
    }
    const warns = c.logs.filter((l) => l.includes("payment.unreconciled"))
    expect(warns).toEqual([
      "[notifications] payment.unreconciled payment_session_id=payses_1 source=event",
    ])
  })
})

describe("customer message pause (AG-015-09)", () => {
  it("checks customer_message.send for the order's store before sending", async () => {
    const c = fakeContainer({
      tables: { order: [{ ...paidOrder(), sales_channel_id: "sc_store" }] },
    })
    expect(await sendOrderConfirmation(c.container, "order_1")).toBe("sent")
    expect(c.pauseScopes).toEqual([
      { action: "customer_message.send", store_id: "store_1" },
    ])
  })

  it("defers instead of sending while paused", async () => {
    const c = fakeContainer({ tables: { order: [paidOrder()] }, paused: true })
    expect(await sendOrderConfirmation(c.container, "order_1")).toBe("paused")
    expect(c.notifications).toHaveLength(0)
    expect(c.store.markDeferred).toHaveBeenCalled()
  })

  it("fails closed without governance or when the store lookup fails", async () => {
    const c1 = fakeContainer({
      tables: { order: [paidOrder()] },
      governance: undefined,
    })
    expect(await sendOrderConfirmation(c1.container, "order_1")).toBe("paused")
    const c2 = fakeContainer({
      tables: { order: [{ ...paidOrder(), sales_channel_id: "sc_x" }] },
      storeLaunch: {
        findStoreByChannel: async () => {
          throw new Error("down")
        },
      },
    })
    expect(await sendOrderConfirmation(c2.container, "order_1")).toBe("paused")
    expect(c1.notifications.length + c2.notifications.length).toBe(0)
  })

  it("an order without a store profile is checked with store_id null", async () => {
    const c = fakeContainer({ tables: { order: [paidOrder()] } })
    expect(await sendOrderConfirmation(c.container, "order_1")).toBe("sent")
    const o = fakeContainer({
      tables: { order: [{ ...paidOrder(), sales_channel_id: "sc_other" }] },
    })
    expect(await sendOrderConfirmation(o.container, "order_1")).toBe("sent")
    expect([...c.pauseScopes, ...o.pauseScopes]).toEqual([
      { action: "customer_message.send", store_id: null },
      { action: "customer_message.send", store_id: null },
    ])
  })
})

describe("pauseExpiredException (IR-W2-55 L2)", () => {
  const row = {
    id: "ndsp_1",
    template: ORDER_CONFIRMATION,
    subject_id: "order_1",
    created_at: new Date("2026-12-01T00:00:00.000Z"),
  }
  it("opens one governance_denied exception with identifiers only, under the order's store", async () => {
    const exceptions = new RecordingExceptionPort()
    const c = fakeContainer({ exceptions })
    await pauseExpiredException(c.container)(row, {
      action: "customer_message.send",
      sales_channel_id: "sc_store",
    })
    expect(exceptions.opened).toEqual([
      expect.objectContaining({
        kind: "governance_denied",
        store_id: "store_1",
        order_id: "order_1",
        subject_type: "notification_dispatch",
        subject_id: "ndsp_1",
        dedupe_key: "notification-paused-expired:ndsp_1",
        reason_code: "customer_message_paused_expired",
        evidence: {
          dispatch_id: "ndsp_1",
          template: ORDER_CONFIRMATION,
          action: "customer_message.send",
          recorded_at: "2026-12-01T00:00:00.000Z",
        },
        retry_eligible: false,
        approval_required: false,
      }),
    ])
  })

  it("files it under global without a store, and no order id for other templates", async () => {
    const exceptions = new RecordingExceptionPort()
    const c = fakeContainer({ exceptions })
    await pauseExpiredException(c.container)(
      { id: "ndsp_2", template: "other", subject_id: "x" },
      { action: "customer_message.send", sales_channel_id: null }
    )
    await pauseExpiredException(c.container)(
      { ...row, id: "ndsp_3" },
      { action: "customer_message.send", sales_channel_id: "sc_none" }
    )
    expect(exceptions.opened.map((e) => [e.store_id, e.order_id])).toEqual([
      ["global", null],
      ["global", "order_1"],
    ])
    expect(exceptions.opened[0].evidence.recorded_at).toBeNull()
  })

  it("throws when no exception port is bound, so the message keeps waiting", async () => {
    const c = fakeContainer({})
    await expect(
      pauseExpiredException(c.container)(row, {
        action: "customer_message.send",
        sales_channel_id: null,
      })
    ).rejects.toThrow()
  })
})

describe("order status link in the confirmation (AG-016-05)", () => {
  const q = () =>
    fakeQuery({ order: [{ ...paidOrder(), sales_channel_id: "sc_1" }] })
  it("passes id, sales channel and locale to the link builder and adds status_url", async () => {
    const link = jest.fn(async () => "https://shop.example/nl/status/abc")
    const p: any = await prepareOrderConfirmation(q(), "order_1", link)
    expect(link).toHaveBeenCalledWith("order_1", "sc_1", "de-DE")
    expect(p.data.status_url).toBe("https://shop.example/nl/status/abc")
  })
  it("passes a null sales channel when the order has none or a non-string one", async () => {
    const link = jest.fn(async () => null)
    const none = fakeQuery({ order: [{ ...paidOrder(), sales_channel_id: 7 }] })
    const p: any = await prepareOrderConfirmation(none, "order_1", link)
    expect(link).toHaveBeenCalledWith("order_1", null, "de-DE")
    expect(p.data).not.toHaveProperty("status_url")
  })
})

describe("status_url never stays in the stored notification row (IR-W2-79 L1)", () => {
  const data = { status_url: "https://shop.example/s/secret" }
  const mail = (k = "order-confirmation:order_1:1") => ({
    to: "g@example.com",
    template: ORDER_CONFIRMATION,
    data,
    idempotency_key: k,
  })
  function withPg(
    raw: jest.Mock,
    over: Parameters<typeof fakeContainer>[0] = {}
  ) {
    const c = fakeContainer(over)
    const resolve = c.container.resolve
    c.container.resolve = (k: string) =>
      k === ContainerRegistrationKeys.PG_CONNECTION ? { raw } : resolve(k)
    return c
  }
  it("removes status_url from the row of this attempt after sending", async () => {
    const raw = jest.fn(async (..._a: unknown[]) => undefined)
    const c = withPg(raw)
    await dispatchDeps(c.container).send(mail())
    expect(raw).toHaveBeenCalledTimes(1)
    expect(raw.mock.calls[0][0]).toContain(`"data" - 'status_url'`)
    expect(raw.mock.calls[0][1]).toEqual(["order-confirmation:order_1:1"])
  })
  it("also removes it when the provider failed, and still reports the failure", async () => {
    const raw = jest.fn(async (..._a: unknown[]) => undefined)
    const c = withPg(raw, { createThrows: true })
    await expect(dispatchDeps(c.container).send(mail())).rejects.toThrow(
      "ETIMEDOUT"
    )
    expect(raw).toHaveBeenCalledTimes(1)
  })
  it("a failing cleanup never fails the send", async () => {
    const raw = jest.fn(async () => {
      throw new Error("db down")
    })
    const c = withPg(raw)
    await expect(dispatchDeps(c.container).send(mail())).resolves.toEqual({
      external_id: "<m@test>",
    })
  })
  it("a missing pg connection never fails the send either", async () => {
    const c = fakeContainer()
    await expect(dispatchDeps(c.container).send(mail())).resolves.toEqual({
      external_id: "<m@test>",
    })
  })
  it("does no cleanup when the mail carries no status_url", async () => {
    const raw = jest.fn()
    const c = withPg(raw)
    await dispatchDeps(c.container).send({ ...mail(), data: { a: 1 } })
    expect(raw).not.toHaveBeenCalled()
  })
})

describe("messagePauseCheck store lookup", () => {
  const run = (storeLaunch: unknown, channel: string | null = "sc_x") => {
    const scopes: unknown[] = []
    const container = {
      resolve: (k: string) =>
        k === "governance"
          ? {
              authorize: async () => ({ decision: "deny" }),
              confirm: async () => undefined,
              isPaused: async (s: unknown) => {
                scopes.push(s)
                return false
              },
            }
          : storeLaunch,
    }
    return { check: messagePauseCheck(container), scopes, channel }
  }
  it("falls back to the store profile id when the id is not a sales channel", async () => {
    const { check, scopes } = run({
      findStoreByChannel: async () => null,
      getStore: async (id: string) => ({ id: `profile_${id}` }),
    })!
    await check({ action: "customer_message.send", sales_channel_id: "sc_x" })
    expect(scopes).toEqual([
      { action: "customer_message.send", store_id: "profile_sc_x" },
    ])
  })
  it("uses store_id null when the profile lookup rejects or is not available", async () => {
    const a = run({
      findStoreByChannel: async () => null,
      getStore: async () => {
        throw new Error("nope")
      },
    })!
    await a.check({ action: "x", sales_channel_id: "sc_x" })
    const b = run({ findStoreByChannel: async () => null })!
    await b.check({ action: "x", sales_channel_id: "sc_x" })
    expect(a.scopes).toEqual([{ action: "x", store_id: null }])
    expect(b.scopes).toEqual([{ action: "x", store_id: null }])
  })
  it("skips the lookup without a sales channel", async () => {
    const find = jest.fn()
    const { check, scopes } = run({ findStoreByChannel: find })!
    await check({ action: "x", sales_channel_id: null })
    expect(find).not.toHaveBeenCalled()
    expect(scopes).toEqual([{ action: "x", store_id: null }])
  })
})

describe("entry points when the container is broken (AG-015-18)", () => {
  const broken = (logger?: unknown) =>
    ({
      resolve: (k: string) => {
        if (k === ContainerRegistrationKeys.LOGGER && logger) return logger
        throw new Error(`not registered: ${k}`)
      },
    }) as any
  it("sendOrderConfirmation reports busy and logs a code only", async () => {
    const error = jest.fn()
    await expect(
      sendOrderConfirmation(broken({ error }), "order_1")
    ).resolves.toBe("busy")
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0][0])).toContain(
      "notification.container_unavailable"
    )
  })
  it("alertUnreconciled reports busy and stays silent when there is no logger either", async () => {
    await expect(
      alertUnreconciled(broken(), "payses_abc", "detection")
    ).resolves.toBe("busy")
  })
  it("alertUnreconciled skips an id that is not a payment session", async () => {
    await expect(
      alertUnreconciled(broken(), "order_1", "detection")
    ).resolves.toBe("skipped")
  })
})

describe("sendCustomerMail", () => {
  it("enqueues the dispatch row and attempts it once", async () => {
    const c = fakeContainer({ tables: { order: [paidOrder()] } })
    const r = await sendCustomerMail(c.container, ORDER_CONFIRMATION, "order_1")
    expect(r).toBe("sent")
    expect(c.store.ensureDispatch).toHaveBeenCalledWith(
      ORDER_CONFIRMATION,
      "order_1"
    )
    expect(c.notifications).toHaveLength(1)
    // the flow already wrote the row: a second call finds it sent, not pending
    expect(
      await sendCustomerMail(c.container, ORDER_CONFIRMATION, "order_1")
    ).not.toBe("sent")
    expect(c.notifications).toHaveLength(1)
  })
  it("never throws: a store failure reports busy", async () => {
    const c = fakeContainer()
    c.store.ensureDispatch.mockRejectedValueOnce(new Error("db down"))
    await expect(
      sendCustomerMail(c.container, ORDER_CONFIRMATION, "order_1")
    ).resolves.toBe("busy")
    expect(c.notifications).toHaveLength(0)
  })
})

describe("hardBouncedException (IR-W2-102 M1)", () => {
  it("opens one exception with identifiers only, under the order's store", async () => {
    const exceptions = new RecordingExceptionPort()
    const c = fakeContainer({ exceptions })
    const row = {
      id: "ndsp_2",
      template: ORDER_CONFIRMATION,
      subject_id: "order_1",
    }
    await hardBouncedException(c.container)(row, {
      action: "customer_message.send",
      sales_channel_id: "sc_store",
    })
    await hardBouncedException(c.container)(
      { ...row, id: "ndsp_3" },
      { action: "customer_message.send", sales_channel_id: null }
    )
    expect(exceptions.opened[0]).toEqual(
      expect.objectContaining({
        kind: "governance_denied",
        store_id: "store_1",
        order_id: "order_1",
        dedupe_key: "notification-hard-bounced:ndsp_2",
        reason_code: "customer_message_undeliverable",
        evidence: {
          dispatch_id: "ndsp_2",
          template: ORDER_CONFIRMATION,
          action: "customer_message.send",
        },
      })
    )
    expect(exceptions.opened[1]).toMatchObject({ store_id: "global" })
  })
})

describe("mailFailedException (B127-06)", () => {
  it("opens one deduped exception with identifiers and reason only", async () => {
    const exceptions = new RecordingExceptionPort()
    const c = fakeContainer({ exceptions })
    const row = {
      id: "ndsp_9",
      template: ORDER_CONFIRMATION,
      subject_id: "order_9",
    }
    await mailFailedException(c.container)(row, "ETIMEDOUT")
    await mailFailedException(c.container)(row, "ETIMEDOUT")
    expect(exceptions.opened[0]).toEqual(
      expect.objectContaining({
        dedupe_key: "notification-failed:ndsp_9",
        reason_code: "customer_mail_failed",
        order_id: "order_9",
        evidence: {
          dispatch_id: "ndsp_9",
          template: ORDER_CONFIRMATION,
          reason: "ETIMEDOUT",
        },
      })
    )
    expect(JSON.stringify(exceptions.opened[0])).not.toMatch(/@/)
  })
})
