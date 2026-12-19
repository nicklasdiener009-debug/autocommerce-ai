import {
  httpsBase,
  prepareOrderCancelled,
  prepareOrderShipped,
  preparePrivacyCompleted,
  prepareRefundIssued,
  prepareReturnNotice,
  returnTemplateFor,
  sendNewsletterConfirm,
} from "../customer-container"
import { POST_PURCHASE_MODULE } from "../../post-purchase"
import { PRIVACY_REQUEST_MODULE } from "../../privacy-request"
import { STORE_LAUNCH_MODULE } from "../../store-launch/setup"
import {
  RETURN_APPROVED,
  RETURN_RECEIVED,
  RETURN_REJECTED,
} from "../templates/customer"

/**
 * AG-013-12: the prepare* functions behind the customer e-mail send paths.
 * Medusa's query and the module services are in-memory fakes. Asserts who is
 * mailed, what the message carries (ids and stored data only), the pause
 * subject, and that unpaid, erased or changed-state records send nothing.
 */

const paid = () => true
const unpaid = () => false

const order = (over: Record<string, unknown> = {}) => ({
  id: "order_1",
  display_id: 7,
  email: "guest@example.com",
  locale: "de-DE",
  currency_code: "eur",
  sales_channel_id: "sc_1",
  shipping_address: { country_code: "de" },
  ...over,
})

function query(tables: Record<string, any[]>) {
  return {
    graph: async (c: any) => ({
      data: (tables[c.entity] ?? []).filter((r) =>
        Object.entries(c.filters ?? {}).every(([k, v]) => r[k] === v)
      ),
    }),
  }
}

describe("shipped", () => {
  const tables = (o = order()) => ({
    order_fulfillment: [{ fulfillment_id: "ful_1", order_id: "order_1" }],
    order: [
      {
        ...o,
        fulfillments: [
          {
            id: "ful_1",
            labels: [
              {
                tracking_url:
                  "https://jouw.postnl.nl/track-and-trace/3SABC12345",
              },
            ],
          },
        ],
      },
    ],
  })
  it("is ready with the https tracking link and the order's pause subject", async () => {
    const p = await prepareOrderShipped(query(tables()), paid, "ful_1")
    expect(p).toMatchObject({
      kind: "ready",
      to: "guest@example.com",
      data: {
        locale: "de-DE",
        display_id: 7,
        tracking_url: "https://jouw.postnl.nl/track-and-trace/3SABC12345",
      },
      pause: { action: "customer_message.send", sales_channel_id: "sc_1" },
    })
  })
  it("drops a non-https tracking link", async () => {
    const t = tables()
    t.order[0].fulfillments[0].labels[0].tracking_url = "http://x.example"
    const p: any = await prepareOrderShipped(query(t), paid, "ful_1")
    expect(p.data.tracking_url).toBeNull()
  })
  it.each([
    "https://jouw.postnl.nl.evil.example/track",
    "https://track.example/abc",
    "https://user:pw@jouw.postnl.nl/x",
    "https://jouw.postnl.nl:8443/x",
    "javascript:alert(1)",
  ])(
    "B148-03b: drops a link outside the carrier allow-list (%s)",
    async (url) => {
      const t = tables()
      t.order[0].fulfillments[0].labels[0].tracking_url = url
      const p: any = await prepareOrderShipped(query(t), paid, "ful_1")
      expect(p.data.tracking_url).toBeNull()
    }
  )
  it("skips an unpaid order and an unknown fulfillment", async () => {
    expect(await prepareOrderShipped(query(tables()), unpaid, "ful_1")).toEqual(
      {
        kind: "skip",
        reason: "not_paid",
      }
    )
    expect(
      await prepareOrderShipped(query(tables()), paid, "ful_9")
    ).toMatchObject({
      kind: "not_ready",
    })
  })
  it("skips an invalid recipient", async () => {
    const p = await prepareOrderShipped(
      query(tables(order({ email: "nope" }))),
      paid,
      "ful_1"
    )
    expect(p).toEqual({ kind: "skip", reason: "invalid_recipient" })
  })
})

describe("cancelled", () => {
  it("mails a paid order only", async () => {
    const q = query({ order: [order()] })
    expect(await prepareOrderCancelled(q, paid, "order_1")).toMatchObject({
      kind: "ready",
      to: "guest@example.com",
    })
    expect(await prepareOrderCancelled(q, unpaid, "order_1")).toEqual({
      kind: "skip",
      reason: "not_paid",
    })
    expect(await prepareOrderCancelled(q, paid, "order_x")).toEqual({
      kind: "skip",
      reason: "order_not_found",
    })
  })
})

describe("refund issued", () => {
  const svc = (refund: Record<string, unknown>) => ({
    resolve: (k: string) => {
      if (k !== POST_PURCHASE_MODULE) throw new Error("no")
      return {
        getRefund: async (id: string, store: string) => {
          if (id !== "rr_1" || store !== "st_1") throw new Error("nf")
          return refund
        },
      }
    },
  })
  const q = query({ order: [order()] })
  it("formats the amount from minor units", async () => {
    const p: any = await prepareRefundIssued(
      q,
      svc({
        status: "succeeded",
        order_id: "order_1",
        currency: "eur",
        amount_minor: 1995,
      }),
      "st_1:rr_1"
    )
    expect(p.kind).toBe("ready")
    expect(p.data.amount).toBeCloseTo(19.95)
    expect(p.data.currency_code).toBe("eur")
  })
  it("waits for a final refund and skips unknown ones", async () => {
    expect(
      await prepareRefundIssued(
        q,
        svc({ status: "submitted", order_id: "order_1", amount_minor: 1 }),
        "st_1:rr_1"
      )
    ).toMatchObject({ kind: "not_ready" })
    expect(await prepareRefundIssued(q, svc({}), "st_2:rr_1")).toEqual({
      kind: "skip",
      reason: "refund_not_found",
    })
    expect(await prepareRefundIssued(q, svc({}), "garbage")).toEqual({
      kind: "skip",
      reason: "bad_subject",
    })
  })
})

describe("return notices", () => {
  const svc = (status: string) => ({
    resolve: () => ({
      getReturn: async () => ({ status, order_id: "order_1" }),
    }),
  })
  const q = query({ order: [order()] })
  it("maps states to templates", () => {
    expect(returnTemplateFor("authorised")).toBe(RETURN_APPROVED)
    expect(returnTemplateFor("rejected")).toBe(RETURN_REJECTED)
    expect(returnTemplateFor("received")).toBe(RETURN_RECEIVED)
    expect(returnTemplateFor("in_transit")).toBeNull()
    expect(returnTemplateFor(5)).toBeNull()
  })
  it("sends only while the return is in the announced state", async () => {
    expect(
      await prepareReturnNotice(
        q,
        svc("authorised"),
        RETURN_APPROVED,
        "st:ret1"
      )
    ).toMatchObject({ kind: "ready", to: "guest@example.com" })
    expect(
      await prepareReturnNotice(q, svc("rejected"), RETURN_APPROVED, "st:ret1")
    ).toEqual({ kind: "skip", reason: "state_changed" })
    expect(
      await prepareReturnNotice(q, svc("rejected"), RETURN_REJECTED, "st:ret1")
    ).toMatchObject({ kind: "ready" })
    expect(
      await prepareReturnNotice(q, svc("closed"), RETURN_RECEIVED, "st:ret1")
    ).toMatchObject({ kind: "ready" })
  })
})

describe("privacy completed", () => {
  const svc = (req: Record<string, unknown>) => ({
    resolve: (k: string) => {
      if (k !== PRIVACY_REQUEST_MODULE) throw new Error("no")
      return { getRequest: async () => req }
    },
  })
  it("mails the stored contact in the request language, pause by store", async () => {
    const p: any = await preparePrivacyCompleted(
      svc({
        id: "prq_1",
        store_id: "st_1",
        status: "completed",
        language: "de",
        contact: { email: "a@example.com" },
      }),
      "st_1:prq_1"
    )
    expect(p).toMatchObject({
      kind: "ready",
      to: "a@example.com",
      data: { locale: "de-DE", reference: "prq_1" },
      pause: { sales_channel_id: "st_1" },
    })
  })
  it("sends nothing after erasure or before completion", async () => {
    expect(
      await preparePrivacyCompleted(
        svc({
          id: "p",
          store_id: "s",
          status: "completed",
          language: "nl",
          contact: { email: null },
        }),
        "s:p"
      )
    ).toEqual({ kind: "skip", reason: "no_recipient" })
    expect(
      await preparePrivacyCompleted(
        svc({
          id: "p",
          store_id: "s",
          status: "in_progress",
          language: "nl",
          contact: { email: "a@example.com" },
        }),
        "s:p"
      )
    ).toMatchObject({ kind: "not_ready" })
  })
})

describe("newsletter confirm", () => {
  const KEY = `msub_${"a".repeat(64)}`
  function fake(
    opts: {
      paused?: boolean
      status?: string
      storefront?: string | null
      noStore?: boolean
    } = {}
  ) {
    const sent: any[] = []
    const warns: string[] = []
    const c = {
      resolve: (k: string) => {
        if (k === "logger") return { warn: (m: string) => warns.push(m) }
        if (k === STORE_LAUNCH_MODULE)
          return {
            findStoreByChannel: async () =>
              opts.noStore
                ? null
                : {
                    id: "st_1",
                    storefront_url:
                      opts.storefront === undefined
                        ? "https://shop.example"
                        : opts.storefront,
                  },
          }
        if (k === "notification")
          return {
            createNotifications: async (m: any) => {
              sent.push(m)
              return { status: opts.status ?? "success" }
            },
          }
        // governance port: not bound -> fail closed unless the test binds one
        if (opts.paused === false && /governance/i.test(k))
          return { isPaused: async () => false }
        throw new Error(`unresolved ${k}`)
      },
    }
    return { c: c as any, sent, warns }
  }
  const input = {
    store_id: "sc_1",
    subject_key: KEY,
    token: "t".repeat(32),
    address: "n@example.com",
  }

  it("httpsBase accepts https origins only", () => {
    expect(httpsBase("https://a.example/x")).toBe("https://a.example")
    expect(httpsBase("http://a.example")).toBeNull()
    expect(httpsBase("https://u:p@a.example")).toBeNull()
    expect(httpsBase("javascript:alert(1)")).toBeNull()
  })
  it("fails closed (paused) when governance cannot answer, and sends nothing", async () => {
    const { c, sent } = fake()
    expect(await sendNewsletterConfirm(c, input)).toBe("paused")
    expect(sent).toHaveLength(0)
  })
  it("rejects malformed input and a non-https storefront", async () => {
    const f = fake({ storefront: "http://shop.example" })
    expect(await sendNewsletterConfirm(f.c, { ...input, address: "bad" })).toBe(
      "skipped"
    )
    expect(await sendNewsletterConfirm(f.c, input)).toBe("skipped")
    expect(f.sent).toHaveLength(0)
  })
  it("refuses to send when the store is unknown (no global URL fallback)", async () => {
    const f = fake({ noStore: true })
    expect(await sendNewsletterConfirm(f.c, input)).toBe("skipped")
    expect(f.sent).toHaveLength(0)
  })
})
