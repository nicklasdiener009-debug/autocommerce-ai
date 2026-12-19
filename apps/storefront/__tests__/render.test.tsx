// Rendering of page states with fixtures (no backend): empty, notices,
// unavailable, errors and every payment state.
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/actions", () => ({
  forgetStaleCartAction: vi.fn(),
  startCheckoutAction: vi.fn(),
  addToCartAction: vi.fn(),
}))

import { CartContents } from "@/components/CartContents"
import { CheckoutFormView } from "@/components/CheckoutForm"
import { OrderStatusSection } from "@/components/OrderStatusSection"
import { PaymentStatus } from "@/components/PaymentStatus"
import { ProductGrid } from "@/components/ProductGrid"
import { ProductPurchase } from "@/components/ProductPurchase"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { toCartView } from "@/lib/cart"
import { toProductView } from "@/lib/catalogue"
import { emptyCheckoutState } from "@/lib/checkout-form"
import { cartFixture, mugProduct, orderFixture, shirtProduct } from "./fixtures"

const noop = async () => {}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ /g, " ")

describe("loading and messages", () => {
  it("announces loading politely and errors as alerts", () => {
    expect(
      renderToStaticMarkup(<LoadingState label={nl.states.loading} />)
    ).toContain('role="status"')
    expect(
      renderToStaticMarkup(
        <StatusMessage tone="error">
          {de.states.backendUnavailable}
        </StatusMessage>
      )
    ).toContain('role="alert"')
  })
})

describe("catalogue", () => {
  it("renders the empty state", () => {
    const html = renderToStaticMarkup(
      <ProductGrid locale="nl" dict={nl} products={[]} />
    )
    expect(html).toContain(nl.catalogue.empty)
  })

  it("renders products with backend prices and a sold-out badge", () => {
    const soldOut = toProductView({
      ...mugProduct,
      id: "prod_cap",
      handle: "demo-cap",
      variants: [{ ...mugProduct.variants![0], inventory_quantity: 0 }],
    })!
    const html = text(
      renderToStaticMarkup(
        <ProductGrid
          locale="de"
          dict={de}
          products={[toProductView(shirtProduct)!, soldOut]}
        />
      )
    )
    expect(html).toContain("ab 20,00 €")
    expect(html).toContain(de.catalogue.soldOut)
  })

  it("gives product card links no aria-label, so the name is the visible text (axe label-content-name-mismatch)", () => {
    const markup = renderToStaticMarkup(
      <ProductGrid
        locale="nl"
        dict={nl}
        products={[toProductView(mugProduct)!]}
      />
    )
    expect(markup).toMatch(/<a [^>]*href="\/nl\/products\/demo-mug"/)
    expect(markup).not.toMatch(/<a [^>]*aria-label=/)
  })
})

describe("product purchase", () => {
  it("shows an unavailable variant as not orderable", () => {
    const view = toProductView({
      ...mugProduct,
      variants: [{ ...mugProduct.variants![0], inventory_quantity: 0 }],
    })!
    const html = renderToStaticMarkup(
      <ProductPurchase locale="nl" product={view} text={nl.product} />
    )
    expect(html).toContain(nl.product.unavailableHint)
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*data-testid="add-to-cart"/
    )
  })

  it("enables add to cart for an available variant", () => {
    const html = renderToStaticMarkup(
      <ProductPurchase
        locale="de"
        product={toProductView(shirtProduct)!}
        text={de.product}
      />
    )
    expect(html).toContain(de.product.inStock)
    expect(html).toContain('value="variant_m_blue"')
    expect(html).not.toMatch(
      /<button[^>]*disabled=""[^>]*data-testid="add-to-cart"/
    )
  })
})

describe("cart", () => {
  it("renders the empty cart with the reset notice", () => {
    const html = renderToStaticMarkup(
      <CartContents
        locale="nl"
        dict={nl}
        cart={null}
        notice="reset"
        updateAction={noop}
        removeAction={noop}
      />
    )
    expect(html).toContain(nl.cart.empty)
    expect(html).toContain(nl.cart.resetNotice)
  })

  it("renders lines and the backend total unchanged", () => {
    const markup = renderToStaticMarkup(
      <CartContents
        locale="nl"
        dict={nl}
        cart={toCartView(cartFixture)}
        notice={null}
        updateAction={noop}
        removeAction={noop}
      />
    )
    const html = text(markup)
    expect(html).toContain("Mok")
    expect(html).toContain("€ 25,01")
    expect(html).toContain(nl.cart.shippingAtCheckout)
    expect(html).toContain("Gratis verzending vanaf € 50")
    expect(markup).toContain('aria-label="Mok verwijderen"')
  })

  it("shows the free-shipping hint in German and hides it once shipping is free", () => {
    const view = toCartView(cartFixture)
    const deHtml = renderToStaticMarkup(
      <CartContents
        locale="de"
        dict={de}
        cart={view}
        notice={null}
        updateAction={noop}
        removeAction={noop}
      />
    )
    expect(deHtml).toContain("Kostenloser Versand ab 50 €")
    const free = renderToStaticMarkup(
      <CartContents
        locale="de"
        dict={de}
        cart={{
          ...view,
          hasShippingMethod: true,
          shippingTotal: { amount: 0, currencyCode: "eur" },
        }}
        notice={null}
        updateAction={noop}
        removeAction={noop}
      />
    )
    expect(free).not.toContain("free-shipping-hint")
  })

  it("renders the update error", () => {
    const html = renderToStaticMarkup(
      <CartContents
        locale="de"
        dict={de}
        cart={toCartView(cartFixture)}
        notice="update_error"
        updateAction={noop}
        removeAction={noop}
      />
    )
    expect(html).toContain(de.cart.updateError)
  })
})

describe("checkout form", () => {
  it("renders labelled fields, the fixed country and no error initially", () => {
    const html = renderToStaticMarkup(
      <CheckoutFormView
        locale="de"
        text={de.checkout}
        legal={de.legal}
        shownTotalCents={2501}
        state={emptyCheckoutState}
        pending={false}
        action={noop}
      />
    )
    for (const id of [
      "email",
      "first_name",
      "last_name",
      "address_1",
      "address_2",
      "postal_code",
      "city",
    ]) {
      expect(html).toContain(`for="checkout-${id}"`)
    }
    expect(html).toContain('value="Deutschland"')
    expect(html).toContain('pattern="[0-9]{5}"')
    expect(html).not.toContain('role="alert"')
  })

  it("shows field errors and backend error codes", () => {
    const html = renderToStaticMarkup(
      <CheckoutFormView
        locale="nl"
        text={nl.checkout}
        legal={nl.legal}
        shownTotalCents={2501}
        state={{
          values: { email: "x" },
          fieldErrors: { email: "invalid_email" },
          formError: "item_unavailable",
        }}
        pending={false}
        action={noop}
      />
    )
    expect(html).toContain(nl.checkout.errors.invalid_email)
    expect(html).toContain(nl.checkout.errors.item_unavailable)
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain(
      'aria-describedby="checkout-email-hint checkout-email-error"'
    )
  })

  it.each([
    [2501, "2501"],
    [null, ""],
  ])("sends the shown total %s along as a hidden field", (cents, value) => {
    const html = renderToStaticMarkup(
      <CheckoutFormView
        locale="nl"
        text={nl.checkout}
        legal={nl.legal}
        shownTotalCents={cents}
        state={emptyCheckoutState}
        pending={false}
        action={noop}
      />
    )
    expect(html).toContain(
      `<input type="hidden" name="shown_total_cents" value="${value}"/>`
    )
  })

  it.each([
    ["nl", nl, "Bestelling met betalingsverplichting"],
    ["de", de, "Zahlungspflichtig bestellen"],
  ] as const)(
    "shows the %s order button wording and legal links",
    (loc, dict, label) => {
      const html = renderToStaticMarkup(
        <CheckoutFormView
          locale={loc}
          text={dict.checkout}
          legal={dict.legal}
          shownTotalCents={2501}
          state={emptyCheckoutState}
          pending={false}
          action={noop}
        />
      )
      expect(html).toMatch(
        new RegExp(`data-testid="checkout-submit"[^>]*>${label}<`)
      )
      expect(html).toContain(dict.legal.checkoutPricesNote)
      for (const page of [
        "terms",
        "privacy",
        "withdrawal",
        "withdrawal-form",
        "imprint",
      ])
        expect(html).toContain(`href="/${loc}/legal/${page}"`)
      expect(html).not.toContain("ec.europa.eu")
    }
  )

  it("disables submit while pending", () => {
    const html = renderToStaticMarkup(
      <CheckoutFormView
        locale="nl"
        text={nl.checkout}
        legal={nl.legal}
        shownTotalCents={2501}
        state={emptyCheckoutState}
        pending
        action={noop}
      />
    )
    expect(html).toContain(nl.checkout.submitting)
  })
})

describe("payment states", () => {
  it.each([
    "pending",
    "failed",
    "expired",
    "canceled",
    "needs_attention",
    "no_access",
  ] as const)("renders %s without order data", (view) => {
    const html = renderToStaticMarkup(
      <PaymentStatus locale="nl" dict={nl} view={view} order={orderFixture} />
    )
    expect(html).toContain(`data-state="${view}"`)
    expect(html).toContain(`data-testid="order-state"`)
    expect(html).not.toContain("order-confirmation")
    expect(html).not.toContain("Utrecht")
  })

  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "failed and expired (%s) say nothing was charged and offer the cart",
    (locale, dict) => {
      for (const view of ["failed", "expired"] as const) {
        const html = renderToStaticMarkup(
          <PaymentStatus locale={locale} dict={dict} view={view} />
        )
        expect(html).toContain(
          view === "failed" ? dict.payment.failedText : dict.payment.expiredText
        )
        expect(html).toContain(`href="/${locale}/cart"`)
        expect(html).toContain('data-testid="back-to-cart"')
      }
    }
  )

  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "no access (%s) explains expired mail links without order data",
    (locale, dict) => {
      const html = renderToStaticMarkup(
        <PaymentStatus
          locale={locale}
          dict={dict}
          view="no_access"
          order={orderFixture}
        />
      )
      expect(html).toContain(dict.payment.noAccessLinkHint)
      expect(html).not.toContain("Utrecht")
    }
  )

  it("renders the paid confirmation from the backend order", () => {
    const html = text(
      renderToStaticMarkup(
        <PaymentStatus
          locale="de"
          dict={de}
          view="paid"
          order={orderFixture}
          orderLink="/de/order/x"
        />
      )
    )
    expect(html).toContain(de.payment.paidTitle)
    expect(html).toContain("#1001")
    expect(html).toContain("t***@example.com")
    expect(html).toContain("Test Klant, Utrecht, Niederlande")
    expect(html).toContain("25,00 €")
  })

  it("starts the pending poller in its polling phase", () => {
    const html = renderToStaticMarkup(
      <PaymentStatus locale="de" dict={de} view="pending" />
    )
    expect(html).toContain('data-poll-phase="polling"')
    expect(html).toContain(de.payment.pendingText)
  })
})

describe("status temporarily unavailable (B-01)", () => {
  it("offers a retry instead of hiding the order", () => {
    const html = renderToStaticMarkup(
      <OrderStatusSection
        locale="nl"
        dict={nl}
        data={{ kind: "unavailable" }}
        showOrderLink
      />
    )
    expect(html).toContain('data-state="unavailable"')
    expect(html).toContain(nl.payment.unavailableText)
    expect(html).toContain('data-testid="status-retry"')
    expect(html).not.toContain(nl.payment.noAccessTitle)
  })
})

describe("needs_attention (payment captured, no order)", () => {
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "is final in %s: no polling, no pay-again link",
    (locale, dict) => {
      const html = renderToStaticMarkup(
        <PaymentStatus locale={locale} dict={dict} view="needs_attention" />
      )
      expect(html).toContain(dict.payment.needsAttentionText)
      expect(html).not.toContain("pending-poller")
      expect(html).not.toContain('data-testid="back-to-cart"')
      expect(html).not.toMatch(/refund|terugbetal|erstatt|rückzahl/i)
    }
  )
})

describe("a11y follow-up (AG-013-06)", () => {
  it("labels each cart update button with its line title", () => {
    const html = renderToStaticMarkup(
      <CartContents
        locale="nl"
        dict={nl}
        cart={toCartView(cartFixture)}
        notice={null}
        updateAction={noop}
        removeAction={noop}
      />
    )
    expect(html).toMatch(/aria-label="Aantal bijwerken: [^"]+"/)
  })

  it("links the checkout error summary to the invalid fields", () => {
    const html = renderToStaticMarkup(
      <CheckoutFormView
        locale="nl"
        text={nl.checkout}
        legal={nl.legal}
        shownTotalCents={2501}
        state={{
          ...emptyCheckoutState,
          fieldErrors: { email: "required", city: "required" },
        }}
        pending={false}
        action={noop}
      />
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('tabindex="-1"')
    expect(html).toContain('href="#checkout-email"')
    expect(html).toContain('href="#checkout-city"')
    expect(html).not.toContain('href="#checkout-address_1"')
  })
})

describe("cart edit refused while the payment is being confirmed (B133-09)", () => {
  it.each([
    ["nl", nl, /bevestigd/],
    ["de", de, /bestätigt/],
  ] as const)(
    "%s: shows the message and a reload link, and keeps the cart",
    (locale, dict, pattern) => {
      const html = renderToStaticMarkup(
        <CartContents
          locale={locale}
          dict={dict}
          cart={toCartView(cartFixture)}
          notice="payment_pending"
          updateAction={async () => {}}
          removeAction={async () => {}}
        />
      )
      expect(html).toContain('data-testid="cart-payment-pending"')
      expect(dict.cart.paymentPending).toMatch(pattern)
      expect(html).toContain(`href="/${locale}/cart"`)
      expect(html).toContain(dict.cart.reload)
      // The cart lines are still shown under the notice.
      expect(html).toContain('data-testid="cart-totals"')
    }
  )
})
