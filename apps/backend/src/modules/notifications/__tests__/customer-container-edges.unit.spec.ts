import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  emitCustomerEvent,
  httpsBase,
  prepareCustomer,
  prepareOrderShipped,
  prepareRefundIssued,
  prepareReturnNotice,
  preparePrivacyCompleted,
  returnTemplateFor,
  sendCustomerEmail,
  sendNewsletterConfirm,
  statusLinkFor,
} from "../customer-container"
import { ORDER_ACCESS_MODULE } from "../../order-access"
import { POST_PURCHASE_MODULE } from "../../post-purchase"
import { PRIVACY_REQUEST_MODULE } from "../../privacy-request"
import { STORE_LAUNCH_MODULE } from "../../store-launch/setup"

/**
 * Edge paths of the customer e-mail wiring (AG-013-12, AG-016-05): the status
 * link builder, the event emit, the newsletter send and its redaction, and the
 * dispatcher entry. Fakes only; asserts what is sent, kept or dropped.
 */

const REF = "a".repeat(22)
const ENV_ON = { ORDER_LINK_SECRET: "s".repeat(40) }

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>
) {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k]
    if (vars[k] === undefined) delete process.env[k]
    else process.env[k] = vars[k]
  }
  try {
    await fn()
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

describe("httpsBase", () => {
  it("returns null for non-strings and unparsable strings", () => {
    expect(httpsBase(undefined)).toBeNull()
    expect(httpsBase(42)).toBeNull()
    expect(httpsBase("not a url")).toBeNull()
    expect(httpsBase("https://user@a.example")).toBeNull()
  })
})

describe("statusLinkFor", () => {
  function setup(
    over: {
      storefront?: string | null
      cart?: unknown
      ref?: string | null
      accessThrows?: boolean
      store?: unknown
    } = {}
  ) {
    const resolver = {
      resolve: (k: string) => {
        if (k === STORE_LAUNCH_MODULE)
          return {
            findStoreByChannel: async () =>
              over.store !== undefined
                ? over.store
                : {
                    id: "st_1",
                    storefront_url:
                      over.storefront === undefined
                        ? "https://shop.example"
                        : over.storefront,
                  },
          }
        if (k === ORDER_ACCESS_MODULE)
          return {
            findByCart: async () => {
              if (over.accessThrows) throw new Error("db down")
              return over.ref === null ? null : { order_ref: over.ref ?? REF }
            },
          }
        throw new Error(`unresolved ${k}`)
      },
    }
    const query = {
      graph: async () => ({
        data: over.cart === undefined ? [{ cart_id: "cart_1" }] : over.cart,
      }),
    }
    return statusLinkFor(resolver as any, query as any)
  }

  it("builds a signed https link on the store's storefront origin", async () => {
    await withEnv(ENV_ON, async () => {
      const url = await setup()("order_1", "sc_1", "de-DE")
      expect(url).toMatch(
        new RegExp(`^https://shop\\.example/de/order/${REF}/link\\?k=`)
      )
    })
  })
  it("returns null without a signing secret", async () => {
    await withEnv({ ORDER_LINK_SECRET: undefined }, async () => {
      expect(await setup()("order_1", "sc_1", "nl-NL")).toBeNull()
    })
  })
  it.each([
    ["no sales channel", {}, null],
    ["unknown store", { store: null }, "sc_1"],
    ["no https storefront", { storefront: "http://shop.example" }, "sc_1"],
    ["no cart for the order", { cart: [] }, "sc_1"],
    ["a non-string cart id", { cart: [{ cart_id: 5 }] }, "sc_1"],
    ["no order access row", { ref: null }, "sc_1"],
    ["a failing lookup", { accessThrows: true }, "sc_1"],
    ["a reference that cannot be signed", { ref: "short" }, "sc_1"],
  ])("returns null for %s", async (_n, over, channel) => {
    await withEnv(ENV_ON, async () => {
      expect(await setup(over as any)("order_1", channel, "nl-NL")).toBeNull()
    })
  })
})

describe("prepareOrderShipped status link", () => {
  it("carries the status link the builder returns and null when it returns nothing", async () => {
    const q = {
      graph: async (c: any) =>
        c.entity === "order_fulfillment"
          ? { data: [{ order_id: "order_1" }] }
          : {
              data: [
                {
                  id: "order_1",
                  display_id: 1,
                  email: "g@example.com",
                  locale: "nl-NL",
                  currency_code: "eur",
                  fulfillments: [{ id: "ful_1", labels: [] }],
                },
              ],
            },
    } as any
    const link = jest.fn(async () => "https://shop.example/nl/order/x/link?k=1")
    const withLink: any = await prepareOrderShipped(
      q,
      () => true,
      "ful_1",
      link
    )
    expect(withLink.data.status_url).toBe(
      "https://shop.example/nl/order/x/link?k=1"
    )
    expect(link).toHaveBeenCalledWith("order_1", null, "nl-NL")
    expect(withLink.data.tracking_url).toBeNull()
    const without: any = await prepareOrderShipped(q, () => true, "ful_1")
    expect(without.data.status_url).toBeNull()
  })
})

describe("refund amount formatting", () => {
  const q = (o: Record<string, unknown>) =>
    ({
      graph: async () => ({
        data: [
          { id: "order_1", email: "g@example.com", locale: "nl-NL", ...o },
        ],
      }),
    }) as any
  const svc = (refund: Record<string, unknown>) => ({
    resolve: (k: string) => {
      if (k === POST_PURCHASE_MODULE)
        return {
          getRefund: async () => ({
            status: "succeeded",
            order_id: "order_1",
            ...refund,
          }),
        }
      throw new Error("x")
    },
  })
  it("uses two decimals when the currency code is not valid", async () => {
    const p: any = await prepareRefundIssued(
      q({}),
      svc({ currency: "bad!", amount_minor: 1234 }),
      "st_1:ref_1"
    )
    expect(p.data.amount).toBe(12.34)
    expect(p.data.currency_code).toBe("bad!")
  })
  it("uses zero-decimal currencies as they are", async () => {
    const p: any = await prepareRefundIssued(
      q({}),
      svc({ currency: "jpy", amount_minor: 500 }),
      "st_1:ref_1"
    )
    expect(p.data.amount).toBe(500)
  })
  it("falls back to the order currency, then eur, and reads { numeric } amounts", async () => {
    const a: any = await prepareRefundIssued(
      q({ currency_code: "usd" }),
      svc({ amount_minor: { numeric: 250 } }),
      "st_1:ref_1"
    )
    expect(a.data.currency_code).toBe("usd")
    expect(a.data.amount).toBe(2.5)
    const b: any = await prepareRefundIssued(
      q({}),
      svc({ amount_minor: "abc" }),
      "st_1:ref_1"
    )
    expect(b.data.currency_code).toBe("eur")
    expect(b.data.amount).toBe(0)
  })
  it("skips a malformed subject without reading anything", async () => {
    for (const s of ["nocolon", ":x", "a b:c", "st_1:"]) {
      expect(await prepareRefundIssued(q({}), svc({}), s)).toEqual({
        kind: "skip",
        reason: "bad_subject",
      })
    }
  })
})

describe("return and privacy notices", () => {
  it("skip a malformed subject, a missing record and a missing order", async () => {
    const none = {
      resolve: () => ({
        getReturn: async () => {
          throw new Error("x")
        },
        getRequest: async () => {
          throw new Error("x")
        },
      }),
    } as any
    const q = { graph: async () => ({ data: [] }) } as any
    expect(
      await prepareReturnNotice(q, none, "return-received", "bad")
    ).toEqual({ kind: "skip", reason: "bad_subject" })
    expect(
      await prepareReturnNotice(q, none, "return-received", "st_1:r1")
    ).toEqual({ kind: "skip", reason: "return_not_found" })
    const found = {
      resolve: () => ({
        getReturn: async () => ({ status: "received", order_id: "o" }),
      }),
    } as any
    expect(
      await prepareReturnNotice(q, found, "return-received", "st_1:r1")
    ).toEqual({ kind: "skip", reason: "order_not_found" })
    expect(await prepareReturnNotice(q, found, "marketing", "st_1:r1")).toEqual(
      { kind: "skip", reason: "state_changed" }
    )
    expect(await preparePrivacyCompleted(none, "bad")).toEqual({
      kind: "skip",
      reason: "bad_subject",
    })
    expect(await preparePrivacyCompleted(none, "st_1:q1")).toEqual({
      kind: "skip",
      reason: "request_not_found",
    })
  })
  it("privacy: German requests get German mail, others Dutch", async () => {
    const c = (language: string) =>
      ({
        resolve: (k: string) =>
          k === PRIVACY_REQUEST_MODULE
            ? {
                getRequest: async () => ({
                  id: "req_1",
                  status: "completed",
                  language,
                  contact: { email: "p@example.com" },
                  store_id: "st_1",
                }),
              }
            : undefined,
      }) as any
    const de: any = await preparePrivacyCompleted(c("de"), "st_1:req_1")
    const fr: any = await preparePrivacyCompleted(c("fr"), "st_1:req_1")
    expect(de.data).toMatchObject({ locale: "de-DE", reference: "req_1" })
    expect(fr.data.locale).toBe("nl-NL")
  })
  it("returnTemplateFor maps nothing for non-strings or unknown states", () => {
    expect(returnTemplateFor(undefined)).toBeNull()
    expect(returnTemplateFor(3)).toBeNull()
    expect(returnTemplateFor("in_transit")).toBeNull()
  })
})

describe("prepareCustomer routing", () => {
  const container = (resolved: Record<string, unknown>) =>
    ({
      resolve: (k: string) => {
        if (k in resolved) return resolved[k]
        throw new Error(`unresolved ${k}`)
      },
    }) as any
  it("returns null for a template that is not a customer template", () => {
    const c = container({ query: { graph: async () => ({ data: [] }) } })
    expect(prepareCustomer(c, () => true, "order-confirmation", "x")).toBeNull()
  })
  it.each([
    ["order-shipped", "ful_1", "order_link_missing"],
    ["order-cancelled", "order_1", "order_not_found"],
    ["refund-issued", "bad", "bad_subject"],
    ["return-approved", "bad", "bad_subject"],
    ["return-rejected", "bad", "bad_subject"],
    ["return-received", "bad", "bad_subject"],
    ["privacy-completed", "bad", "bad_subject"],
  ])("%s goes to its own preparer", async (template, subject, reason) => {
    const c = container({ query: { graph: async () => ({ data: [] }) } })
    const p = prepareCustomer(c, () => true, template, subject)
    expect(p).not.toBeNull()
    expect(await p).toMatchObject({ reason })
  })
})

describe("sendCustomerEmail", () => {
  it("writes the dispatch row and attempts it through the dispatcher", async () => {
    const deps: any = {
      store: {
        ensureDispatch: jest.fn(async () => ({ id: "ndsp_1", created: true })),
        claim: jest.fn(async () => null),
      },
      logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
    }
    await sendCustomerEmail(deps, "order-cancelled", "order_1")
    expect(deps.store.ensureDispatch).toHaveBeenCalledWith(
      "order-cancelled",
      "order_1"
    )
    expect(deps.store.claim).toHaveBeenCalled()
  })
})

describe("emitCustomerEvent", () => {
  function setup(
    over: {
      ensureThrows?: boolean
      emitThrows?: boolean
      noBus?: boolean
      noLogger?: boolean
    } = {}
  ) {
    const warns: string[] = []
    const emitted: any[] = []
    const ensured: any[] = []
    const c = {
      resolve: (k: string) => {
        if (k === "logger") {
          if (over.noLogger) throw new Error("no logger")
          return { warn: (m: string) => warns.push(m) }
        }
        if (k === "event_bus") {
          if (over.noBus) throw new Error("no bus")
          return {
            emit: async (m: unknown) => {
              if (over.emitThrows) throw new Error("bus down")
              emitted.push(m)
            },
          }
        }
        return {
          ensureDispatch: async (t: string, s: string) => {
            if (over.ensureThrows) throw new Error("db down")
            ensured.push([t, s])
          },
        }
      },
    } as any
    return { c, warns, emitted, ensured }
  }
  it("writes the dispatch row first, then emits identifiers only", async () => {
    const { c, emitted, ensured, warns } = setup()
    await emitCustomerEvent(
      c,
      "ac.refund.succeeded",
      { store_id: "s", refund_request_id: "r" },
      { template: "refund-issued", subject: "s:r" }
    )
    expect(ensured).toEqual([["refund-issued", "s:r"]])
    expect(emitted).toEqual([
      {
        name: "ac.refund.succeeded",
        data: { store_id: "s", refund_request_id: "r" },
      },
    ])
    expect(warns).toEqual([])
  })
  it("emits without a dispatch row when none is asked for", async () => {
    const { c, emitted, ensured } = setup()
    await emitCustomerEvent(c, "ac.x", { a: "b" })
    expect(ensured).toEqual([])
    expect(emitted).toHaveLength(1)
  })
  it("a failed dispatch row is logged and the event is still emitted", async () => {
    const { c, emitted, warns } = setup({ ensureThrows: true })
    await emitCustomerEvent(c, "ac.x", {}, { template: "t", subject: "s" })
    expect(warns.join(" ")).toContain("event.dispatch_row_failed")
    expect(emitted).toHaveLength(1)
  })
  it("a failed or missing bus is logged and never throws", async () => {
    const a = setup({ emitThrows: true })
    await expect(emitCustomerEvent(a.c, "ac.x", {})).resolves.toBeUndefined()
    expect(a.warns.join(" ")).toContain("event.emit_failed")
    const b = setup({ noBus: true })
    await expect(emitCustomerEvent(b.c, "ac.x", {})).resolves.toBeUndefined()
    expect(b.warns.join(" ")).toContain("event.emit_failed")
  })
  it("never throws even without a logger", async () => {
    const { c } = setup({
      noLogger: true,
      emitThrows: true,
      ensureThrows: true,
    })
    await expect(
      emitCustomerEvent(c, "ac.x", {}, { template: "t", subject: "s" })
    ).resolves.toBeUndefined()
  })
})

describe("sendNewsletterConfirm send path", () => {
  const KEY = `msub_${"b".repeat(64)}`
  const input = {
    store_id: "sc_1",
    subject_key: KEY,
    token: "t".repeat(32),
    address: "n@example.com",
  }
  function setup(
    over: {
      paused?: boolean
      status?: string
      createThrows?: boolean
      pgThrows?: boolean
      noLogger?: boolean
      noPg?: boolean
    } = {}
  ) {
    const sent: any[] = []
    const warns: string[] = []
    const raw = jest.fn(async (..._a: unknown[]) => {
      if (over.pgThrows) throw new Error("db down")
    })
    const c = {
      resolve: (k: string) => {
        if (k === "logger") {
          if (over.noLogger) throw new Error("no logger")
          return { warn: (m: string) => warns.push(m) }
        }
        if (k === STORE_LAUNCH_MODULE)
          return {
            findStoreByChannel: async () => ({
              id: "st_1",
              storefront_url: "https://shop.example",
            }),
          }
        if (k === "notification")
          return {
            createNotifications: async (m: any) => {
              sent.push(m)
              if (over.createThrows) throw new Error("smtp down")
              return { status: over.status ?? "success" }
            },
          }
        if (k === ContainerRegistrationKeys.PG_CONNECTION) {
          if (over.noPg) throw new Error("no pg")
          return { raw }
        }
        if (/governance/i.test(k))
          return {
            authorize: async () => ({ decision: "deny" }),
            confirm: async () => undefined,
            isPaused: async () => over.paused ?? false,
          }
        throw new Error(`unresolved ${k}`)
      },
    } as any
    return { c, sent, warns, raw }
  }
  it("sends the confirm mail with the store's link and redacts the stored row", async () => {
    const { c, sent, raw, warns } = setup()
    expect(await sendNewsletterConfirm(c, { ...input, locale: "de-DE" })).toBe(
      "sent"
    )
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: "n@example.com",
      channel: "email",
      template: "newsletter-confirm",
    })
    const url = new URL(sent[0].data.confirm_url)
    expect(url.origin + url.pathname).toBe(
      "https://shop.example/de/newsletter/confirm"
    )
    expect(url.searchParams.get("store")).toBe("sc_1")
    expect(url.searchParams.get("subject")).toBe(KEY)
    expect(url.searchParams.get("token")).toBe(input.token)
    // the idempotency key holds a hash of the token, never the token
    expect(sent[0].idempotency_key).toMatch(
      new RegExp(`^newsletter-confirm:${KEY}:[0-9a-f]{16}$`)
    )
    expect(sent[0].idempotency_key).not.toContain(input.token)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(raw.mock.calls[0][0]).toContain(`"to" = 'redacted'`)
    expect(raw.mock.calls[0][1]).toEqual([sent[0].idempotency_key])
    expect(warns).toEqual([])
  })
  it("defaults to Dutch", async () => {
    const { c, sent } = setup()
    await sendNewsletterConfirm(c, input)
    expect(new URL(sent[0].data.confirm_url).pathname).toBe(
      "/nl/newsletter/confirm"
    )
  })
  it("a pause for the store drops the send", async () => {
    const { c, sent, warns } = setup({ paused: true })
    expect(await sendNewsletterConfirm(c, input)).toBe("paused")
    expect(sent).toHaveLength(0)
    expect(warns.join(" ")).toContain("newsletter.paused")
  })
  it("a provider answer other than success is failed and still redacted", async () => {
    const { c, raw, warns } = setup({ status: "pending" })
    expect(await sendNewsletterConfirm(c, input)).toBe("failed")
    expect(warns.join(" ")).toContain("newsletter.not_confirmed")
    expect(raw).toHaveBeenCalledTimes(1)
  })
  it("a provider error is failed, logged by event name only, and redacted", async () => {
    const { c, raw, warns } = setup({ createThrows: true })
    expect(await sendNewsletterConfirm(c, input)).toBe("failed")
    expect(warns.join(" ")).toContain("newsletter.send_failed")
    expect(warns.join(" ")).not.toContain(input.address)
    expect(warns.join(" ")).not.toContain(input.token)
    expect(raw).toHaveBeenCalledTimes(1)
  })
  it("a failed redaction is logged and does not change the result", async () => {
    const a = setup({ pgThrows: true })
    expect(await sendNewsletterConfirm(a.c, input)).toBe("sent")
    expect(a.warns.join(" ")).toContain("newsletter.redact_failed")
    const b = setup({ noPg: true })
    expect(await sendNewsletterConfirm(b.c, input)).toBe("sent")
    expect(b.warns.join(" ")).toContain("newsletter.redact_failed")
  })
  it("works without a logger", async () => {
    const { c } = setup({ noLogger: true, status: "failure" })
    expect(await sendNewsletterConfirm(c, input)).toBe("failed")
  })
  it.each([
    ["store id", { store_id: "bad id!" }],
    ["subject key", { subject_key: "msub_short" }],
    ["short token", { token: "t".repeat(15) }],
    ["long token", { token: "t".repeat(201) }],
    ["address", { address: "nope" }],
  ])("skips a malformed %s", async (_n, over) => {
    const { c, sent } = setup()
    expect(await sendNewsletterConfirm(c, { ...input, ...over })).toBe(
      "skipped"
    )
    expect(sent).toHaveLength(0)
  })
})
