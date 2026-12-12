import {
  render,
  renderOrderConfirmation,
  type OrderEmailData,
} from "../templates"
import { renderOwnerDigest, eur } from "../templates/owner-digest"
import { renderCustomerEmail } from "../templates/customer"

const opts = { envLabel: "TEST", supportContact: "help@support.test" }
const BAD = /undefined|NaN|\[object|\{\{|\}\}|\$\{/

describe("ops-alert template", () => {
  it("renders rule, severity, state and detail lines, one per line", () => {
    const r = render(
      "ops-alert",
      {
        summary: "Payments queue stuck\r\nBcc: x@example.test",
        kind: "firing",
        rule: "payments.queue",
        severity: "SEV1",
        details: { count: 3, oldest: "2026-12-12" },
      },
      { ...opts, envLabel: "STAGING" }
    )
    expect(r.subject).toBe("[STAGING] Alert SEV1: payments.queue")
    expect(r.text.split("\n")).toEqual([
      "Payments queue stuck Bcc: x@example.test",
      "",
      "state: firing",
      "rule: payments.queue",
      "severity: SEV1",
      "count: 3",
      "oldest: 2026-12-12",
    ])
    expect(r.html).toContain("<pre>")
  })
  it("says Recovered for a recovered alert and escapes html", () => {
    const r = render(
      "ops-alert",
      { summary: "<b>ok</b>", kind: "recovered", rule: "r", severity: "SEV2" },
      opts
    )
    expect(r.subject).toBe("[TEST] Recovered SEV2: r")
    expect(r.html).toContain("&lt;b&gt;ok&lt;/b&gt;")
    expect(r.html).not.toContain("<b>")
  })
  it("renders an empty alert without undefined text", () => {
    const r = render("ops-alert", {}, opts)
    expect(r.subject).toBe("[TEST] Alert :")
    expect(r.text + r.html).not.toMatch(BAD)
  })
})

describe("order confirmation status link", () => {
  const order = (status_url: unknown): OrderEmailData =>
    ({
      locale: "nl-NL",
      display_id: 1,
      currency_code: "eur",
      items: [{ title: "Mok", quantity: 1, unit_price: 5, total: 5 }],
      subtotal: 5,
      shipping_total: 0,
      tax_total: 0,
      total: 5,
      status_url,
    }) as unknown as OrderEmailData
  it("includes a plain https link", () => {
    const r = renderOrderConfirmation(
      order("https://shop.example/status?t=abc"),
      opts
    )
    expect(r.text).toContain("https://shop.example/status?t=abc")
  })
  it.each([
    ["http link", "http://shop.example/s"],
    ["credentials", "https://u:p@shop.example/s"],
    ["user only", "https://u@shop.example/s"],
    ["not a url", "not a url"],
    ["a number", 42],
    ["missing", undefined],
  ])("leaves out the link for %s", (_n, v) => {
    const r = renderOrderConfirmation(order(v), opts)
    expect(r.text).not.toContain("shop.example")
    expect(r.html).not.toContain("shop.example")
  })
  it("falls back to Dutch wording and TEST label for an unknown locale and blank label", () => {
    const o = {
      ...order(undefined),
      locale: "fr-FR",
    } as unknown as OrderEmailData
    const r = renderOrderConfirmation(o, { ...opts, envLabel: "  " })
    expect(r.subject).toBe("[TEST] Bevestiging van je bestelling #1")
  })
})

const store = (over: Record<string, unknown> = {}) => ({
  store_id: "st_1",
  markets: [
    {
      market: "nl",
      revenue_minor: "1000",
      contribution_minor: null,
      complete_lines: 0,
      total_lines: 2,
      paid_orders: 1,
      test_data: false,
    },
  ],
  refunds: { count: 1, minor_by_currency: { eur: 250 } },
  chargebacks: { count: 0, minor_by_currency: {} },
  exceptions: { open: 0, high_open: 0 },
  support: { escalated: 0, auto_handled: 0, open: 0, truncated: false },
  pending_approvals: 0,
  truncated: [],
  unavailable: [],
  ...over,
})
const digest = (over: Record<string, unknown> = {}) =>
  ({
    period: { from: "2026-12-07", to: "2026-12-13" },
    generated_at: "2026-12-14T06:00:00Z",
    stores: [store()],
    active_alerts: [],
    active_pauses: [],
    unavailable: [],
    ...over,
  }) as never

describe("owner digest edge cases", () => {
  it("eur: unknown, whole numbers, number input and negatives", () => {
    expect(eur(null)).toBe("unknown")
    expect(eur("5")).toBe("EUR 0.05")
    expect(eur(1999.6)).toBe("EUR 20.00")
    expect(eur("-1005")).toBe("-EUR 10.05")
  })
  it("shows unknown contribution, empty sums as none and no test tag", () => {
    const r = renderOwnerDigest(digest(), opts)
    expect(r.text).toContain("contribution unknown (0/2 lines complete)")
    expect(r.text).not.toContain("[test data]")
    expect(r.text).toContain("Chargebacks (net money out): 0 (none)")
    expect(r.text).toContain("Refunds (net money out): 1 (EUR 2.50)")
    expect(r.text).toContain("Pause states: none active")
    expect(r.text).toContain("Active alerts: 0")
    expect(r.text + r.html).not.toMatch(BAD)
  })
  it("marks test data, truncated reads, truncated scans and unavailable sources", () => {
    const s = store({
      markets: [
        {
          market: "de",
          revenue_minor: "0",
          contribution_minor: "0",
          complete_lines: 1,
          total_lines: 1,
          paid_orders: 0,
          test_data: true,
        },
      ],
      truncated: ["refunds", "chargebacks", "approvals"],
      unavailable: ["support", "exceptions"],
      support: { escalated: 1, auto_handled: 2, open: 3, truncated: true },
    })
    const r = renderOwnerDigest(digest({ stores: [s] }), opts)
    expect(r.text).toContain("paid orders 0 [test data]")
    expect(r.text.match(/\[at least: read limit hit\]/g)).toHaveLength(3)
    expect(r.text).toContain("still open (scan truncated)")
    expect(r.text).toContain("Unavailable: support, exceptions")
  })
  it("says a store has unknown revenue when it has no markets", () => {
    const r = renderOwnerDigest(
      digest({ stores: [store({ markets: [] })] }),
      opts
    )
    expect(r.text).toContain("Revenue and contribution: unknown")
  })
  it("lists active alerts and pauses and top-level unavailable sources", () => {
    const r = renderOwnerDigest(
      digest({
        active_alerts: [{ rule: "r1", severity: "SEV2", summary: "slow" }],
        active_pauses: ["marketing", "orders"],
        unavailable: ["alerts"],
      }),
      { ...opts, envLabel: "" }
    )
    expect(r.text).toContain("  SEV2 r1: slow")
    expect(r.text).toContain("Pause states: marketing, orders")
    expect(r.text).toContain("Unavailable: alerts")
    expect(r.subject).toBe(
      "[TEST] Weekly business digest 2026-12-07 to 2026-12-13"
    )
  })
  it("distinguishes 'No stores' from an unavailable store list", () => {
    expect(renderOwnerDigest(digest({ stores: [] }), opts).text).toContain(
      "No stores."
    )
    expect(
      renderOwnerDigest(digest({ stores: [], unavailable: ["stores"] }), opts)
        .text
    ).toContain("Stores: unknown (store list unavailable)")
  })
})

describe("customer email edge cases", () => {
  const base = { locale: "nl-NL" as const }
  it("drops a tracking link that is not https or not a URL", () => {
    for (const u of ["http://t.example/x", "not a url", "", null]) {
      const r = renderCustomerEmail(
        "order-shipped",
        { ...base, display_id: 5, tracking_url: u },
        opts
      )
      expect(r.text).not.toContain("t.example")
      expect(r.html).not.toContain("<a ")
    }
  })
  it("keeps an https tracking link", () => {
    const r = renderCustomerEmail(
      "order-shipped",
      { ...base, display_id: 5, tracking_url: "https://t.example/x" },
      opts
    )
    expect(r.text).toContain("https://t.example/x")
    expect(r.html).toContain('<a href="https://t.example/x">')
  })
  it("uses the store fallback and TEST label when the profile has neither, and Dutch for unknown locales", () => {
    const r = renderCustomerEmail(
      "order-cancelled",
      { locale: "fr-FR" as never, store_name: null, display_id: 9 },
      { envLabel: "", supportContact: "help@support.test" }
    )
    expect(r.subject.startsWith("[TEST] ")).toBe(true)
    expect(r.text).toContain("Bestelling #9 is geannuleerd")
    expect(r.text + r.html).not.toMatch(BAD)
  })
  it("privacy-completed shows the reference, others show the display id", () => {
    const p = renderCustomerEmail(
      "privacy-completed",
      { ...base, reference: "REQ-77" },
      opts
    )
    expect(p.text + p.subject).toContain("REQ-77")
    const noRef = renderCustomerEmail("privacy-completed", base, opts)
    expect(noRef.text + noRef.subject).not.toMatch(BAD)
    const noId = renderCustomerEmail("refund-issued", base, opts)
    expect(noId.text + noId.subject).not.toMatch(BAD)
  })
  it("refund: amount without a currency is not formatted", () => {
    const withBoth = renderCustomerEmail(
      "refund-issued",
      { ...base, display_id: 3, amount: 12.5, currency_code: "eur" },
      opts
    )
    expect(withBoth.text).toMatch(/12,50/)
    const noCur = renderCustomerEmail(
      "refund-issued",
      { ...base, display_id: 3, amount: 12.5 },
      opts
    )
    expect(noCur.text).not.toMatch(/12,50/)
    expect(noCur.text).not.toMatch(BAD)
  })
  it("newsletter confirmation links come from confirm_url, not tracking_url", () => {
    const r = renderCustomerEmail(
      "newsletter-confirm",
      {
        ...base,
        confirm_url: "https://shop.example/c?t=1",
        tracking_url: "https://evil.example/x",
      },
      opts
    )
    expect(r.text).toContain("https://shop.example/c?t=1")
    expect(r.text).not.toContain("evil.example")
  })
  it("order-shipped adds the status link only when it is https", () => {
    const ok = renderCustomerEmail(
      "order-shipped",
      { ...base, display_id: 1, status_url: "https://shop.example/s" },
      opts
    )
    expect(ok.text).toContain("https://shop.example/s")
    const bad = renderCustomerEmail(
      "order-shipped",
      { ...base, display_id: 1, status_url: "http://shop.example/s" },
      opts
    )
    expect(bad.text).not.toContain("shop.example")
    const other = renderCustomerEmail(
      "order-cancelled",
      { ...base, display_id: 1, status_url: "https://shop.example/s" },
      opts
    )
    expect(other.text).not.toContain("shop.example")
  })
})
