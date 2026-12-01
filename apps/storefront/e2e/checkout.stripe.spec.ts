// Real Stripe TEST-mode journeys (contract v2 sections 5 to 7). They need the
// backend with STRIPE_TEST_SECRET_KEY and `stripe listen` forwarding the
// webhooks, which only the E2E workflow provides (D-020). Without it they are
// skipped and reported as skipped, never as passed. Every "not paid" claim is
// asserted against the backend status route, not only the UI.
import { expect, test } from "@playwright/test"
import { CARDS, STRIPE_ENABLED, type Locale } from "./support/env"
import { T, tid } from "./support/testids"
import {
  addProductFromCatalogue,
  openCart,
  setFirstLineQuantity,
  startCheckout,
} from "./support/shop"
import {
  cancelOnStripe,
  expectCardDeclined,
  hasCardField,
  payWithCard,
} from "./support/stripe"
import {
  expectCartGone,
  expectNeverPaid,
  getCart,
  orderStatus,
  waitForPaid,
} from "./support/backend"
import { recordTiming } from "./support/perf"

test.skip(!STRIPE_ENABLED, "Stripe test mode not available (E2E_STRIPE != 1)")
// Not serial: each journey uses its own cart, so one failure must not hide the others.

for (const locale of ["nl", "de"] as Locale[]) {
  test(`@stripe ${locale}: browse, add, pay with 4242, verified paid order`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000)
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    await setFirstLineQuantity(page, 2)

    const t0 = performance.now()
    const { cartId, ref, token, email } = await startCheckout(page, locale)
    recordTiming("ui.checkout_submit_to_stripe", performance.now() - t0, {
      locale,
    })
    const cart = await getCart(cartId)
    expect(cart.currency_code).toBe("eur")

    // Before paying, the backend must say pending (no webhook yet).
    expect((await orderStatus(ref, token)).state).toBe("pending")

    await payWithCard(page, CARDS.success)
    await page.waitForURL(
      (url) =>
        url.pathname === `/${locale}/checkout/return` &&
        url.searchParams.get("ref") === ref,
      { timeout: 60_000 }
    )
    expect(page.url(), "cart ID never appears in a URL").not.toContain(cartId)

    // The page polls the backend; the webhook (via stripe listen) makes it paid.
    await expect(tid(page, T.orderState)).toHaveAttribute(
      "data-state",
      "paid",
      { timeout: 70_000 }
    )
    const status = await waitForPaid(ref, token)
    const order = status.order!
    expect(order.currency_code.toLowerCase()).toBe("eur")
    expect(order.items).toHaveLength(1)
    expect(order.items[0].quantity).toBe(2)
    expect(order.total).toBe(cart.total)
    expect(order.email).not.toBe(email)
    expect(order.email).toMatch(/^.\*\*\*@example\.com$/)
    await expect(tid(page, T.orderDisplayId)).toContainText(
      String(order.display_id)
    )
    await expect(tid(page, T.orderLine)).toHaveCount(1)

    // A refresh just shows the current backend state.
    await page.reload()
    await expect(tid(page, T.orderState)).toHaveAttribute("data-state", "paid")

    // Bookmarkable order page works in this browser.
    await page.goto(`/${locale}/order/${ref}`)
    await expect(tid(page, T.orderDisplayId)).toContainText(
      String(order.display_id)
    )

    // Guest order access needs the token: a wrong token is a 404 and another
    // browser (no cookie) sees no order data.
    expect((await orderStatus(ref, "wrong-token")).http).toBe(404)
    expect((await orderStatus("unknown-ref", token)).http).toBe(404)
    const stranger = await browser.newContext()
    const other = await stranger.newPage()
    await other.goto(`/${locale}/order/${ref}`)
    await expect(tid(other, T.orderDisplayId)).toHaveCount(0)
    await expect(tid(other, T.orderLine)).toHaveCount(0)
    await stranger.close()

    // The cart was completed into the order: the store API no longer serves it.
    await expectCartGone(cartId)
  })
}

test("@stripe nl: cancel on Stripe keeps the cart and is never paid", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const viewport = page.viewportSize()
  await addProductFromCatalogue(page, "nl")
  await openCart(page)
  const { cartId, ref, token } = await startCheckout(page, "nl")
  await cancelOnStripe(page)
  await page.waitForURL(
    (url) =>
      url.pathname === "/nl/checkout/cancelled" &&
      url.searchParams.get("ref") === ref
  )
  // Stripe can return this tab with a zero-sized viewport; restore the configured
  // Playwright viewport before checking visibility or interacting with the page.
  if (viewport) await page.setViewportSize(viewport)
  await expect(tid(page, T.checkoutCancelled)).toBeVisible()

  const state = await expectNeverPaid(ref, token, 5_000)
  expect(["pending", "canceled", "expired"]).toContain(state)
  const cart = await getCart(cartId)
  expect(cart.completed_at).toBeNull()
  expect(cart.items).toHaveLength(1)

  await tid(page, T.backToCart).click()
  await expect(tid(page, T.cartLine)).toHaveCount(1)
})

test("@stripe de: declined card 4000 0000 0000 0002 is never paid", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await addProductFromCatalogue(page, "de")
  await openCart(page)
  const { cartId, ref, token } = await startCheckout(page, "de")
  await payWithCard(page, CARDS.declined)
  // Stripe keeps the customer on its page with a decline error; no redirect.
  await expectCardDeclined(page)
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  await expectNeverPaid(ref, token, 15_000)
  expect((await getCart(cartId)).completed_at).toBeNull()
})

test("@stripe nl: success URL opened before any payment shows pending", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  await addProductFromCatalogue(page, "nl")
  await openCart(page)
  const { ref, token } = await startCheckout(page, "nl")

  // Same browser (cookies), straight to the success URL without paying: the
  // URL alone must prove nothing.
  const early = await context.newPage()
  await early.goto(`/nl/checkout/return?ref=${encodeURIComponent(ref)}`)
  await expect(tid(early, T.orderState)).toHaveAttribute(
    "data-state",
    "pending"
  )
  await expect(tid(early, T.orderDisplayId)).toHaveCount(0)
  await expectNeverPaid(ref, token, 5_000)
})

test("@stripe nl: a return page opened before paying turns paid by itself after the real webhook (AG6-07)", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000)
  await addProductFromCatalogue(page, "nl")
  await openCart(page)
  const { ref, token } = await startCheckout(page, "nl")

  // Same browser, success URL first: it must poll while pending. A marker on
  // window proves the later switch to paid needed no reload.
  const early = await context.newPage()
  await early.goto(`/nl/checkout/return?ref=${encodeURIComponent(ref)}`)
  await expect(tid(early, T.orderState)).toHaveAttribute(
    "data-state",
    "pending"
  )
  await early.evaluate(() => {
    ;(window as unknown as { __acNoReload?: boolean }).__acNoReload = true
  })

  // Pay in the first tab; payment truth arrives only via the webhook.
  await payWithCard(page, CARDS.success)
  await expect(tid(early, T.orderState)).toHaveAttribute("data-state", "paid", {
    timeout: 70_000,
  })
  expect(
    await early.evaluate(
      () => (window as unknown as { __acNoReload?: boolean }).__acNoReload
    ),
    "the poller refreshed the page in place"
  ).toBe(true)
  const status = await waitForPaid(ref, token)
  await expect(tid(early, T.orderDisplayId)).toContainText(
    String(status.order!.display_id)
  )
})

test("@stripe nl: changing the cart after checkout start leaves no payable old session", async ({
  page,
}) => {
  test.setTimeout(180_000)
  await addProductFromCatalogue(page, "nl")
  await openCart(page)
  const first = await startCheckout(page, "nl")

  // Back in the shop, change the cart and start checkout again.
  await page.goto("/nl/cart")
  await setFirstLineQuantity(page, 2)
  const second = await startCheckout(page, "nl")
  expect(second.cartId).toBe(first.cartId)
  expect(
    second.stripeUrl,
    "a new Checkout Session for the new amount"
  ).not.toBe(first.stripeUrl)

  // The old session must no longer accept a card (expired by the backend).
  await page.goto(first.stripeUrl)
  expect(
    await hasCardField(page, 15_000),
    "expired Checkout Session offers no card form"
  ).toBe(false)
  await expectNeverPaid(second.ref, second.token, 5_000)

  // The new session pays for the new cart total.
  const cart = await getCart(second.cartId)
  await page.goto(second.stripeUrl)
  await payWithCard(page, CARDS.success)
  const status = await waitForPaid(second.ref, second.token, 70_000)
  expect(status.order!.items[0].quantity).toBe(2)
  expect(status.order!.total).toBe(cart.total)
})
