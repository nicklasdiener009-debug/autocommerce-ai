// Order status page (AG-016-05): link route, request helpers, shipments and
// the cancel/return entry points, in both languages.
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/actions", () => ({ forgetStaleCartAction: vi.fn() }))

import { OrderStatusSection } from "@/components/OrderStatusSection"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { GET as linkRoute } from "@/app/[locale]/order/[ref]/link/route"
import { readLinkToken } from "@/lib/order-link"
import {
  readRequestForm,
  readRequestState,
  submitOrderRequest,
} from "@/lib/order-request"
import type { OrderPageData } from "@/lib/order-page"
import { orderFixture } from "./fixtures"

const REF = "AbCdEfGhIjKlMnOpQrStUv"
const TOKEN = `l1.1800000000.${"A".repeat(43)}`
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

afterEach(() => vi.unstubAllGlobals())

describe("link token shape", () => {
  it("accepts a signed token and nothing else", () => {
    expect(readLinkToken(TOKEN)).toBe(TOKEN)
    for (const bad of [
      undefined,
      "",
      "l1.x.y",
      TOKEN + "x",
      `l2.1800000000.${"A".repeat(43)}`,
      `${TOKEN}\r\nSet-Cookie: a=b`,
    ])
      expect(readLinkToken(bad)).toBeNull()
  })
})

describe("link route", () => {
  const call = (locale: string, ref: string, k?: string, cookie?: string) =>
    linkRoute(
      new Request(
        `https://shop.example/${locale}/order/${ref}/link${k ? `?k=${k}` : ""}`,
        { headers: cookie ? { cookie } : {} }
      ),
      { params: Promise.resolve({ locale, ref }) }
    )

  it("stores the token in an httpOnly cookie and redirects to the clean URL", async () => {
    const r = await call("nl", REF, TOKEN)
    expect(r.status).toBe(303)
    expect(r.headers.get("location")).toBe(`/nl/order/${REF}`)
    expect(r.headers.get("location")).not.toContain("k=")
    expect(r.headers.get("referrer-policy")).toBe("no-referrer")
    expect(r.headers.get("cache-control")).toBe("no-store")
    const cookie = r.headers.get("set-cookie") ?? ""
    expect(cookie).toContain(`ac_order_${REF}=${TOKEN}`)
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("SameSite=Lax")
  })

  it("adds the ref to the ac_orders index and evicts the oldest", async () => {
    const old = [
      "aaaaaaaaaaaaaaaaaaaaaa",
      "bbbbbbbbbbbbbbbbbbbbbb",
      "cccccccccccccccccccccc",
      "dddddddddddddddddddddd",
      "eeeeeeeeeeeeeeeeeeeeee",
    ]
    const r = await call("nl", REF, TOKEN, `ac_orders=${old.join(".")}`)
    const all = r.headers.getSetCookie().join("\n")
    expect(all).toContain(`ac_orders=${old.slice(1).join(".")}.${REF}`)
    expect(all).toContain(`ac_order_${old[0]}=; Max-Age=0`)
  })

  it("sets no cookie for a malformed token, and keeps a checkout token", async () => {
    expect(
      (await call("de", REF, "garbage")).headers.get("set-cookie")
    ).toBeNull()
    expect((await call("de", REF)).headers.get("set-cookie")).toBeNull()
    const kept = await call("de", REF, TOKEN, `ac_order_${REF}=checkout-token`)
    expect(kept.headers.get("set-cookie")).toBeNull()
    const replaced = await call("de", REF, TOKEN, `ac_order_${REF}=l1.1.old`)
    expect(replaced.headers.get("set-cookie")).toContain(TOKEN)
  })

  it("answers 404 for an unknown locale or a malformed reference", async () => {
    expect((await call("fr", REF, TOKEN)).status).toBe(404)
    expect((await call("nl", "short", TOKEN)).status).toBe(404)
  })
})

describe("request form and submit", () => {
  const form = (o: Record<string, string>) => ({ get: (k: string) => o[k] })
  const good = {
    kind: "cancel",
    locale: "nl",
    ref: REF,
    email: "ada@example.com",
    reason: "changed_mind",
  }
  const input = {
    kind: "cancel" as const,
    locale: "nl" as const,
    ref: REF,
    token: TOKEN,
    displayId: 7,
    email: "ada@example.com",
    reason: "changed_mind",
  }
  const backend = (status: number, body: unknown = {}) => {
    const f = vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
    )
    vi.stubGlobal("fetch", f)
    return f
  }

  it("validates the form", () => {
    expect(readRequestForm(form(good))).toMatchObject({ kind: "cancel" })
    expect(readRequestForm(form({ ...good, email: "nope" }))).toBeNull()
    expect(readRequestForm(form({ ...good, reason: "damaged" }))).toBeNull()
    expect(
      readRequestForm(form({ ...good, kind: "return", reason: "damaged" }))
    ).not.toBeNull()
    expect(readRequestForm(form({ ...good, ref: "x" }))).toBeNull()
    expect(readRequestForm(form({ ...good, locale: "fr" }))).toBeNull()
  })

  it("sends the proof with the token and maps answers to states", async () => {
    const f = backend(202, { status: "cancellation_requested" })
    expect(await submitOrderRequest(input)).toBe("cancellation_requested")
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/store\/ac\/self-service\/cancel-request$/)
    expect(JSON.parse(init.body as string)).toEqual({
      order: {
        display_id: 7,
        email: "ada@example.com",
        order_ref: REF,
        token: TOKEN,
      },
      reason: "changed_mind",
      language: "nl",
    })
    backend(202, { status: "under_review", return_request_id: "r1" })
    expect(
      await submitOrderRequest({ ...input, kind: "return", reason: "damaged" })
    ).toBe("under_review")
    const cases: [number, unknown, string][] = [
      [404, { code: "not_found" }, "not_found"],
      [409, { code: "not_cancellable" }, "not_cancellable"],
      [409, { code: "return_already_requested" }, "return_already_requested"],
      [409, { code: "line_not_in_order" }, "return_not_possible"],
      [429, { code: "rate_limited" }, "rate_limited"],
      [400, { code: "invalid_request" }, "invalid"],
      [503, {}, "unavailable"],
    ]
    for (const [status, body, state] of cases) {
      backend(status, body)
      expect(await submitOrderRequest(input)).toBe(state)
    }
  })

  it("never calls the backend for an invalid display id", async () => {
    const f = backend(202)
    expect(await submitOrderRequest({ ...input, displayId: "x" })).toBe(
      "invalid"
    )
    expect(f).not.toHaveBeenCalled()
    expect(readRequestState("received")).toBe("received")
    expect(readRequestState("<script>")).toBeNull()
  })
})

const paid = (over: Partial<Extract<OrderPageData, { kind: "status" }>> = {}) =>
  ({
    kind: "status",
    view: "paid",
    order: orderFixture,
    ref: REF,
    shipments: [],
    actions: {
      can_cancel: false,
      can_return: false,
      cancellation_requested: false,
    },
    ...over,
  }) as OrderPageData

describe.each([
  ["nl", nl],
  ["de", de],
] as const)("order page shipments and requests (%s)", (locale, dict) => {
  const render = (data: OrderPageData) =>
    renderToStaticMarkup(
      <OrderStatusSection
        locale={locale}
        dict={dict}
        data={data}
        showOrderLink={false}
      />
    )

  it("says nothing shipped yet and offers a cancel entry when allowed", () => {
    const html = render(
      paid({
        actions: {
          can_cancel: true,
          can_return: false,
          cancellation_requested: false,
        },
      })
    )
    expect(html).toContain('data-testid="no-shipments"')
    expect(html).toContain(dict.orderStatus.notShippedYet)
    expect(html).toContain(`/${locale}/order/${REF}/request/cancel`)
    expect(html).not.toContain("/request/return")
  })

  it("shows tracking and only a return entry after delivery", () => {
    const html = render(
      paid({
        shipments: [
          {
            carrier: "postnl",
            tracking_number: "3S123",
            tracking_url: "https://tracking.example/3S123",
            status: "in_transit",
            estimated_delivery: "2026-12-20T00:00:00.000Z",
            delivered_at: null,
          },
        ],
        actions: {
          can_cancel: false,
          can_return: true,
          cancellation_requested: false,
        },
      })
    )
    expect(html).toContain('href="https://tracking.example/3S123"')
    expect(html).toContain("noopener noreferrer")
    // The new-tab link says so to screen readers (B124-04).
    expect(html).toContain(
      `<span class="visually-hidden"> (${dict.orderStatus.opensInNewTab})</span>`
    )
    expect(text(html)).toContain("3S123")
    expect(text(html)).toContain(dict.orderStatus.shipmentStatus.in_transit)
    expect(html).toContain(`/${locale}/order/${REF}/request/return`)
    expect(html).not.toContain("/request/cancel")
  })

  it("shows each return step with the current one marked (B168-03)", () => {
    const steps = [
      "in_review",
      "approved",
      "on_the_way",
      "received",
      "completed",
    ] as const
    for (const [i, step] of steps.entries()) {
      const html = render(
        paid({
          returns: [
            {
              step,
              requested_at: "2026-12-10T10:00:00.000Z",
              received_at: null,
              closed_at: null,
            },
          ],
        })
      )
      expect(html).toContain('data-testid="order-returns"')
      expect(html).toContain(`data-step="${step}"`)
      expect(html).toContain('aria-label="' + dict.orderStatus.returnProgress)
      // exactly one current step, and it is this one
      expect(html.match(/aria-current="step"/g)).toHaveLength(1)
      const items = html.match(/<li [^>]*data-done="(true|false)"/g) ?? []
      expect(items).toHaveLength(steps.length)
      expect(items.filter((x) => x.includes('"true"'))).toHaveLength(i + 1)
      expect(text(html)).toContain(dict.orderStatus.returnSteps[step])
    }
  })

  it("shows a rejected or cancelled return as text without a progress list", () => {
    for (const step of ["rejected", "cancelled"] as const) {
      const html = render(
        paid({
          returns: [
            {
              step,
              requested_at: null,
              received_at: null,
              closed_at: null,
            },
          ],
        })
      )
      expect(text(html)).toContain(dict.orderStatus.returnSteps[step])
      expect(html).not.toContain("return-progress")
    }
  })

  it("shows the refund as text only, with no amount (B169-08)", () => {
    const row = (refund: "none" | "processing" | "refunded") =>
      render(
        paid({
          returns: [
            {
              step: "received",
              requested_at: "2026-12-10T10:00:00.000Z",
              received_at: null,
              closed_at: null,
              refund,
            },
          ],
        })
      )
    expect(row("none")).not.toContain("return-refund")
    expect(row("processing")).toContain(
      dict.orderStatus.returnRefund.processing
    )
    const done = row("refunded")
    expect(done).toContain(dict.orderStatus.returnRefund.refunded)
    const panel = done.match(/data-testid="return-refund"[^<]*<\/?[^>]*>?[^<]*/)
    expect(panel?.[0] ?? "").not.toMatch(/€|EUR|\d/)
  })

  it("shows no returns panel without returns", () => {
    expect(render(paid())).not.toContain("order-returns")
    expect(render(paid({ returns: [] }))).not.toContain("order-returns")
  })

  it("offers no request when none is allowed, and notes a pending cancellation", () => {
    expect(render(paid())).not.toContain('data-testid="order-requests"')
    const html = render(
      paid({
        actions: {
          can_cancel: false,
          can_return: false,
          cancellation_requested: true,
        },
      })
    )
    expect(text(html)).toContain(dict.orderStatus.cancellationRequested)
    expect(html).not.toContain("/request/")
  })

  it("shows no fulfilment data without access", () => {
    const html = render({ kind: "status", view: "no_access", ref: REF })
    expect(html).not.toContain("order-shipments")
    expect(html).not.toContain("/request/")
  })
})
