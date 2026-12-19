import { RecordingExceptionPort } from "../../../lib/ops/exception-port"
import { openUnreconciledException } from "../unreconciled-exception"

function fake(
  opts: {
    port?: unknown
    tables?: Record<string, any[]>
    store?: { id: string } | null
    graphThrows?: boolean
    orderAccess?: any[]
  } = {}
) {
  const tables: Record<string, any[]> = opts.tables ?? {
    payment_session: [
      {
        id: "payses_1",
        payment_collection_id: "pc_1",
        amount: 12.5,
        currency_code: "eur",
      },
    ],
    cart_payment_collection: [{ cart_id: "cart_1" }],
    cart: [{ id: "cart_1", sales_channel_id: "sc_1" }],
  }
  const warns: string[] = []
  const port = "port" in opts ? opts.port : new RecordingExceptionPort()
  const registry: Record<string, unknown> = {
    logger: { warn: (m: string) => warns.push(m) },
    query: {
      graph: async (c: any) => {
        if (opts.graphThrows) throw new Error("db down")
        return { data: tables[c.entity] ?? [] }
      },
    },
    store_launch: {
      findStoreByChannel: async () =>
        "store" in opts ? opts.store : { id: "store_1" },
    },
    ops_exception: port,
    ...(opts.orderAccess
      ? {
          order_access: {
            listOrderAccesses: async (f: any) =>
              opts.orderAccess!.filter(
                (r) => r.bound_session_id === f.bound_session_id
              ),
          },
        }
      : {}),
  }
  return {
    container: {
      resolve: (k: string) => {
        if (!(k in registry) || registry[k] === undefined)
          throw new Error(`no ${k}`)
        return registry[k]
      },
    } as any,
    port: port as RecordingExceptionPort,
    warns,
  }
}

describe("openUnreconciledException (AG-015-12b)", () => {
  it("opens one payment_uncertain exception per payment session, ids only", async () => {
    const f = fake()
    expect(
      await openUnreconciledException(f.container, "payses_1", "job")
    ).toEqual({ id: "exc_1", created: true })
    expect(
      await openUnreconciledException(f.container, "payses_1", "event")
    ).toEqual({ id: "exc_1", created: false })
    expect(f.port.opened).toHaveLength(1)
    expect(f.port.opened[0]).toMatchObject({
      kind: "payment_uncertain",
      severity: "high",
      store_id: "store_1",
      order_id: null,
      subject_type: "payment_session",
      subject_id: "payses_1",
      dedupe_key: "payment_unreconciled:payses_1",
      reason_code: "payment_unreconciled",
      recommended_action: "complete_order_or_refund",
      evidence: {
        payment_session_id: "payses_1",
        cart_id: "cart_1",
        amount: "12.5",
        currency_code: "eur",
        source: "job",
      },
    })
  })

  it("uses the sales channel when the channel has no store profile", async () => {
    const f = fake({ store: null })
    await openUnreconciledException(f.container, "payses_1", "job")
    expect(f.port.opened[0].store_id).toBe("sc_1")
  })

  it("records nulls for a session without amount or currency", async () => {
    const f = fake({
      tables: {
        payment_session: [{ id: "payses_1", payment_collection_id: "pc_1" }],
        cart_payment_collection: [{ cart_id: "cart_1" }],
        cart: [{ id: "cart_1", sales_channel_id: "sc_1" }],
      },
    })
    await openUnreconciledException(f.container, "payses_1", "event")
    expect(f.port.opened[0].evidence).toMatchObject({
      amount: null,
      currency_code: null,
    })
  })

  it("logs the port's error code when opening fails", async () => {
    const f = fake({
      port: {
        open: async () => {
          throw Object.assign(new Error("x"), { code: "invalid_request" })
        },
      },
    })
    expect(
      await openUnreconciledException(f.container, "payses_1", "job")
    ).toBeNull()
    expect(f.warns[0]).toContain("code=invalid_request")
  })

  it("a cart without a sales channel has no store", async () => {
    const f = fake({
      tables: {
        payment_session: [{ id: "payses_1", payment_collection_id: "pc_1" }],
        cart_payment_collection: [{ cart_id: "cart_1" }],
        cart: [{ id: "cart_1" }],
      },
    })
    expect(
      await openUnreconciledException(f.container, "payses_1", "job")
    ).toBeNull()
    expect(f.warns[0]).toContain("code=store_unknown")
  })

  it.each([
    ["no port", { port: undefined }, "no_port"],
    ["unknown session", { tables: {} }, "session_not_found"],
    [
      "no cart",
      {
        tables: {
          payment_session: [{ id: "payses_1", payment_collection_id: "pc_1" }],
        },
      },
      "store_unknown",
    ],
    ["query down", { graphThrows: true }, "open_failed"],
  ] as const)(
    "%s: logs and returns null, never throws",
    async (_n, o, code) => {
      const f = fake(o as any)
      expect(
        await openUnreconciledException(f.container, "payses_1", "job")
      ).toBeNull()
      expect(f.warns).toEqual([
        `[notifications] unreconciled_exception.failed payment_session_id=payses_1 code=${code}`,
      ])
    }
  )

  // B171-01: Medusa hard-deletes a replaced payment session; a paid one must
  // still open the exception, with the cart from the webhook hint or the
  // checkout-start binding.
  const goneTables = {
    cart: [{ id: "cart_1", sales_channel_id: "sc_1" }],
  }
  it("a deleted session with the webhook's hint opens the exception, marked session_gone", async () => {
    const f = fake({ tables: goneTables })
    expect(
      await openUnreconciledException(
        f.container,
        "payses_gone",
        "webhook_session_gone",
        { cart_id: "cart_1", amount_cents: 1295 }
      )
    ).toEqual({ id: "exc_1", created: true })
    expect(f.port.opened[0]).toMatchObject({
      store_id: "store_1",
      subject_id: "payses_gone",
      dedupe_key: "payment_unreconciled:payses_gone",
      evidence: {
        payment_session_id: "payses_gone",
        cart_id: "cart_1",
        amount: "12.95",
        currency_code: null,
        session_gone: true,
        source: "webhook_session_gone",
      },
    })
    expect(f.warns).toEqual([])
  })

  it("a deleted session without a hint finds its cart through the start binding", async () => {
    const f = fake({
      tables: goneTables,
      orderAccess: [{ cart_id: "cart_1", bound_session_id: "payses_gone" }],
    })
    expect(
      await openUnreconciledException(f.container, "payses_gone", "job")
    ).toEqual({ id: "exc_1", created: true })
    expect(f.port.opened[0]).toMatchObject({
      evidence: { cart_id: "cart_1", amount: null, session_gone: true },
    })
  })

  it("opens nothing when the session has no cart, so no store can be named", async () => {
    const f = fake({
      tables: {
        payment_session: [
          {
            id: "payses_1",
            payment_collection_id: "pc_1",
            amount: 5,
            currency_code: "eur",
          },
        ],
        cart_payment_collection: [],
      },
    })
    await openUnreconciledException(f.container, "payses_1", "job")
    expect(f.port.opened).toHaveLength(0)
    expect(f.warns.join(" ")).toContain("store_unknown")
  })
})
