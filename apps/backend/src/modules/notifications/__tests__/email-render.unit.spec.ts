import { CUSTOMER_TEMPLATES } from "../templates/customer"
import { orderLegalSeller } from "../templates/order-legal"
import {
  render,
  renderOpsUnreconciled,
  renderOrderConfirmation,
  type EmailLocale,
  type OrderEmailData,
} from "../templates"
import {
  renderAck,
  type AckKind,
  type AckLocale,
} from "../../../lib/support-intake/templates"

/**
 * AG-013-09: render matrix over every customer-facing e-mail template that
 * exists on main (order confirmation, support acknowledgement for questions
 * and privacy requests) in nl and de (ack also en). AG-013-11 adds shipped, cancel, refund,
 * return, newsletter and privacy-completed templates (matrix below).
 */
// Fixed (empty) seller so snapshots never depend on LEGAL_* in the env (B162-04).
const opts = {
  envLabel: "TEST",
  supportContact: "help@shop-nl.example",
  legalSeller: orderLegalSeller({}),
}
const BAD = /undefined|null|NaN|\[object|\{\{|\}\}|%s|\$\{/

const order = (locale: EmailLocale, currency = "eur"): OrderEmailData => ({
  locale,
  display_id: 1042,
  currency_code: currency,
  items: [
    {
      title: "Mok",
      variant_title: "Wit",
      quantity: 3,
      unit_price: 1234.5,
      total: 3703.5,
    },
    {
      title: "Kaart",
      variant_title: null,
      quantity: 1,
      unit_price: 5,
      total: 5,
    },
  ],
  subtotal: 3708.5,
  shipping_total: 4.95,
  tax_total: 643.5,
  total: 3713.45,
})

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ")

describe.each(["nl-NL", "de-DE"] as const)("order confirmation %s", (loc) => {
  const r = renderOrderConfirmation(order(loc), opts)

  it("has no raw keys or undefined, and a plain-text part", () => {
    for (const part of [r.subject, r.text, r.html]) {
      expect(part).not.toMatch(BAD)
    }
    expect(r.text.length).toBeGreaterThan(50)
    expect(r.text).not.toMatch(/<[a-z]/i)
  })

  it("formats currency and prices for the locale", () => {
    const fmt = (n: number) =>
      new Intl.NumberFormat(loc, { style: "currency", currency: "EUR" }).format(
        n
      )
    for (const n of [1234.5, 3703.5, 3708.5, 4.95, 643.5, 3713.45]) {
      expect(r.text).toContain(fmt(n))
      expect(r.html).toContain(fmt(n))
    }
    expect(r.text).not.toContain("$")
  })

  it("html is a full document with the right lang and the same facts as text", () => {
    expect(r.html).toMatch(/^<!doctype html>/i)
    expect(r.html).toContain(`<html lang="${loc.slice(0, 2)}">`)
    expect(textOf(r.html)).toContain("#1042")
    expect(textOf(r.html)).toContain("Mok (Wit)")
  })

  it("is not a marketing mail: no unsubscribe link", () => {
    expect(r.text + r.html).not.toMatch(/unsubscribe|abmelden|afmelden/i)
  })

  it("a non-euro order keeps its own currency", () => {
    const g = renderOrderConfirmation(order(loc, "gbp"), opts)
    expect(g.text).toContain("£")
    expect(g.text).not.toContain("€")
  })

  it("an empty item list does not break", () => {
    const e = renderOrderConfirmation({ ...order(loc), items: [] }, opts)
    expect(e.text).not.toMatch(BAD)
  })
})

describe("order confirmation snapshots", () => {
  it.each(["nl-NL", "de-DE"] as const)("%s", (loc) => {
    const r = renderOrderConfirmation(order(loc), opts)
    expect(r.subject).toMatchSnapshot()
    expect(r.text).toMatchSnapshot()
  })
})

describe.each([
  ["nl-NL", "question"],
  ["nl-NL", "privacy_request"],
  ["de-DE", "question"],
  ["de-DE", "privacy_request"],
  ["en", "question"],
  ["en", "privacy_request"],
] as [AckLocale, AckKind][])(
  "support acknowledgement %s %s",
  (locale, kind) => {
    const r = renderAck(
      { locale, kind, reference: "CASE-77", due_date: "2026-12-31" },
      opts
    )

    it("fills every variable", () => {
      for (const part of [r.subject, r.text, r.html]) {
        expect(part).not.toMatch(BAD)
        expect(part).toContain("CASE-77")
      }
      expect(r.subject).toMatch(/^\[TEST\]/)
      expect(r.text).toContain("help@shop-nl.example")
      expect(r.text).not.toMatch(/<[a-z]/i)
    })

    it("html is a full document with a lang attribute", () => {
      expect(r.html).toMatch(/^<!doctype html>/i)
      expect(r.html).toContain(`<html lang="${locale.slice(0, 2)}">`)
    })

    it("shows privacy due date in the locale's date format", () => {
      if (kind !== "privacy_request") return
      const shown = {
        "nl-NL": "31 december 2026",
        "de-DE": "31. Dezember 2026",
        en: "31 December 2026",
      }[locale]
      expect(r.text).toContain(shown)
      expect(r.text).not.toContain("2026-12-31")
    })

    it("has no unsubscribe link (transactional)", () => {
      expect(r.text + r.html).not.toMatch(/unsubscribe|abmelden|afmelden/i)
    })
  }
)

describe("ops alert", () => {
  it("renders without raw keys", () => {
    const r = renderOpsUnreconciled(
      {
        cart_id: "c1",
        payment_session_id: "ps1",
        payment_id: null,
        captured_at: null,
        amount: null,
        currency_code: null,
        source: "worker",
      },
      opts
    )
    expect(r.text).toContain("n/a")
    expect(r.text).not.toMatch(/undefined|null/)
  })
})

describe.each(
  (["nl-NL", "de-DE"] as const).flatMap((l) =>
    CUSTOMER_TEMPLATES.map((t) => [l, t] as const)
  )
)("customer e-mail %s %s", (loc, tpl) => {
  const data = {
    locale: loc,
    display_id: 1042,
    currency_code: "eur",
    amount: 1234.5,
    carrier: "PostNL",
    tracking_url: "https://track.example/abc?x=1&y=2",
    confirm_url: "https://shop-nl.example/newsletter/confirm?t=abc",
    reason: "Artikel gebruikt <b>",
    reference: "PR-9",
  }
  const r = render(tpl, data, opts)

  it("has no raw keys, a plain-text part and a [TEST] subject", () => {
    for (const part of [r.subject, r.text, r.html]) {
      expect(part).not.toMatch(BAD)
    }
    expect(r.subject).toMatch(/^\[TEST\]/)
    expect(r.text.replace("Artikel gebruikt <b>", "")).not.toMatch(/<[a-z]/i)
    expect(r.text).toContain("help@shop-nl.example")
  })

  it("html has the right lang and escapes values", () => {
    expect(r.html).toMatch(/^<!doctype html>/i)
    expect(r.html).toContain(`<html lang="${loc.slice(0, 2)}">`)
    expect(r.html).not.toContain("<b>")
  })

  it("is transactional: unsubscribe only on marketing mail (none here)", () => {
    expect(r.text + r.html).not.toMatch(/unsubscribe|abmelden|afmelden/i)
  })

  it("uses the store placeholder when no profile name is given", () => {
    expect(r.text).toContain("[Store name]")
  })
})

describe("customer e-mail specifics", () => {
  it.each(["nl-NL", "de-DE"] as const)("refund formats money (%s)", (loc) => {
    const r = render(
      "refund-issued",
      { locale: loc, display_id: 1, currency_code: "eur", amount: 1234.5 },
      opts
    )
    expect(r.text).toContain(
      new Intl.NumberFormat(loc, { style: "currency", currency: "EUR" }).format(
        1234.5
      )
    )
  })

  it("shipped links tracking with escaped ampersand in html, https only", () => {
    const ok = render(
      "order-shipped",
      {
        locale: "nl-NL",
        display_id: 1,
        tracking_url: "https://t.example/a?x=1&y=2",
      },
      opts
    )
    expect(ok.text).toContain("https://t.example/a?x=1&y=2")
    expect(ok.html).toContain("x=1&amp;y=2")
    const bad = render(
      "order-shipped",
      { locale: "nl-NL", display_id: 1, tracking_url: "javascript:alert(1)" },
      opts
    )
    expect(bad.text + bad.html).not.toContain("javascript:")
  })

  it("newsletter confirmation carries the confirm link", () => {
    const r = render(
      "newsletter-confirm",
      { locale: "de-DE", confirm_url: "https://s.example/c?t=1" },
      opts
    )
    expect(r.text).toContain("https://s.example/c?t=1")
  })

  it("subject cannot be header-injected", () => {
    const r = render(
      "order-shipped",
      { locale: "nl-NL", display_id: "1\r\nBcc: x@y.z" },
      opts
    )
    expect(r.subject).not.toMatch(/[\r\n]/)
  })
})

describe("order status link in the confirmation (AG-016-05)", () => {
  const url =
    "https://shop.example/nl/order/AbCdEfGhIjKlMnOpQrStUv/link?k=l1.1.x"
  it.each(["nl-NL", "de-DE"] as const)(
    "%s: text and html carry the https link",
    (loc) => {
      const r = renderOrderConfirmation(
        { ...order(loc), status_url: url },
        opts
      )
      expect(r.text).toContain(url)
      expect(r.html).toContain("href=")
      expect(r.html).toContain("/link?k=l1.1.x")
    }
  )
  it("drops a link that is not https or carries credentials", () => {
    for (const bad of [
      "http://shop.example/x",
      "https://u:p@shop.example/x",
      "javascript:1",
    ]) {
      const r = renderOrderConfirmation(
        { ...order("nl-NL"), status_url: bad },
        opts
      )
      expect(r.text).not.toContain(bad)
    }
  })
  it("has no link without status_url", () => {
    expect(renderOrderConfirmation(order("nl-NL"), opts).text).not.toContain(
      "https://"
    )
  })
})

describe.each(
  (["nl-NL", "de-DE"] as const).flatMap((l) =>
    ["return-received", "refund-issued", "return-rejected"].map(
      (t) => [l, t] as const
    )
  )
)("returns flow mail snapshot %s %s (B128-05)", (loc, tpl) => {
  const r = render(
    tpl,
    {
      locale: loc,
      display_id: 1042,
      currency_code: "eur",
      amount: 12.1,
      reason: "Artikel gebruikt <b>",
    },
    opts
  )
  it("matches the snapshot", () => {
    expect(r.subject).toMatchSnapshot()
    expect(r.text).toMatchSnapshot()
  })
  it("never promises a shipping refund or an amount before the check", () => {
    expect(r.text).not.toMatch(/verzend|shipping|versandkosten|porto/i)
    if (tpl === "return-received") expect(r.text).not.toMatch(/12[,.]10/)
  })
  it("escapes the rejection reason in html", () => {
    expect(r.html).not.toContain("<b>")
  })
})
