import {
  prepareOrderCancelled,
  prepareRefundIssued,
  prepareReturnNotice,
} from "../customer-container"
import { POST_PURCHASE_MODULE } from "../../post-purchase"
import {
  ORDER_CANCELLED,
  ORDER_SHIPPED,
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_RECEIVED,
  RETURN_REJECTED,
  renderCustomerEmail,
} from "../templates/customer"

/** B106-04: order lifecycle e-mail edge cases (text nl/de, partial refund, cancel after ship, return after refund). */

const opts = { envLabel: "TEST", supportContact: "help@example.com" }
const order = (over: Record<string, unknown> = {}) => ({
  id: "order_1",
  display_id: 7,
  email: "guest@example.com",
  locale: "nl-NL",
  currency_code: "eur",
  sales_channel_id: "sc_1",
  fulfillments: [{ id: "ful_1", shipped_at: "2026-12-01" }],
  ...over,
})
const query = (rows: any[]) => ({
  graph: async (c: any) => ({
    data: rows.filter((r) =>
      Object.entries(c.filters ?? {}).every(([k, v]) => r[k] === v)
    ),
  }),
})
const post = (o: { refund?: any; ret?: any }) => ({
  resolve: (k: string) => {
    if (k !== POST_PURCHASE_MODULE) throw new Error("no")
    return {
      getRefund: async () => o.refund,
      getReturn: async () => o.ret,
    }
  },
})
const refund = (amount_minor: unknown, status = "succeeded") => ({
  status,
  order_id: "order_1",
  currency: "eur",
  amount_minor,
})

describe("refund amounts", () => {
  const q = query([order()])
  it("partial refund mails the partial amount, not the order total", async () => {
    const p: any = await prepareRefundIssued(
      q,
      post({ refund: refund(500) }),
      "s:r"
    )
    expect(p.kind).toBe("ready")
    expect(p.data.amount).toBeCloseTo(5)
    const mail = renderCustomerEmail(REFUND_ISSUED, p.data, opts)
    expect(mail.text).toContain("5,00")
  })
  it.each([0, -100, "abc", undefined, null])(
    "a refund of %p sends nothing",
    async (v) => {
      expect(
        await prepareRefundIssued(q, post({ refund: refund(v) }), "s:r")
      ).toEqual({ kind: "skip", reason: "no_refund_amount" })
    }
  )
  it("a refund that is not final waits", async () => {
    expect(
      await prepareRefundIssued(
        q,
        post({ refund: refund(500, "pending") }),
        "s:r"
      )
    ).toMatchObject({ kind: "not_ready" })
  })
})

describe("cancel and return edge cases", () => {
  it("cancel after ship (paid, shipped fulfilment) still mails once the order is cancelled", async () => {
    const p = await prepareOrderCancelled(
      query([order()]),
      () => true,
      "order_1"
    )
    expect(p).toMatchObject({ kind: "ready", to: "guest@example.com" })
  })
  it("a return after a refund is still announced from the return's own state", async () => {
    const q = query([order()])
    const svc = post({ ret: { status: "received", order_id: "order_1" } })
    expect(
      await prepareReturnNotice(q, svc, RETURN_RECEIVED, "s:ret")
    ).toMatchObject({ kind: "ready" })
    // the return left the announced state: nothing is sent
    expect(
      await prepareReturnNotice(
        q,
        post({ ret: { status: "authorised", order_id: "order_1" } }),
        RETURN_RECEIVED,
        "s:ret"
      )
    ).toEqual({ kind: "skip", reason: "state_changed" })
  })
  it("a return whose order is gone sends nothing", async () => {
    expect(
      await prepareReturnNotice(
        query([]),
        post({ ret: { status: "rejected", order_id: "order_1" } }),
        RETURN_REJECTED,
        "s:ret"
      )
    ).toEqual({ kind: "skip", reason: "order_not_found" })
  })
})

describe("lifecycle copy", () => {
  const all = [
    ORDER_SHIPPED,
    ORDER_CANCELLED,
    REFUND_ISSUED,
    RETURN_RECEIVED,
    RETURN_APPROVED,
    RETURN_REJECTED,
  ]
  it.each(["nl-NL", "de-DE"] as const)(
    "%s: every template names the order and has a subject, text and html",
    (locale) => {
      for (const t of all) {
        const m = renderCustomerEmail(
          t,
          { locale, display_id: 42, currency_code: "eur", amount: 12.5 },
          opts
        )
        expect(m.subject).toContain("#42")
        expect(m.text).toContain("#42")
        expect(m.html).toContain(`lang="${locale.slice(0, 2)}"`)
        expect(m.text).not.toMatch(/undefined|NaN|\[object/)
      }
    }
  )
  it("an unknown locale falls back to nl", () => {
    const m = renderCustomerEmail(
      ORDER_CANCELLED,
      { locale: "en-GB" as any, display_id: 1 },
      opts
    )
    expect(m.text).toContain("geannuleerd")
  })
  it("a rejection reason is one line and HTML-escaped", () => {
    const m = renderCustomerEmail(
      RETURN_REJECTED,
      {
        locale: "de-DE",
        display_id: 3,
        reason: "<script>x</script>\nzweite Zeile",
      },
      opts
    )
    expect(m.html).not.toContain("<script>")
    expect(m.text).not.toContain("\nzweite")
  })
  it("a non-https tracking link is dropped from the shipped mail", () => {
    const m = renderCustomerEmail(
      ORDER_SHIPPED,
      {
        locale: "nl-NL",
        display_id: 5,
        tracking_url: "http://t.example/1",
        status_url: "javascript:alert(1)",
      },
      opts
    )
    expect(m.text).not.toContain("http://")
    expect(m.html).not.toContain("javascript:")
  })
})
