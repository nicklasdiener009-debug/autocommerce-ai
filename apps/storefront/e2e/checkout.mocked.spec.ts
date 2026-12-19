// Checkout journeys against a local Stripe FIXTURE (B122-07), for the CI job
// "e2e-stripe-mock". No live Stripe, no keys: the backend runs with
// NODE_ENV=test and STRIPE_FIXTURE_API_URL, and the signed webhooks are
// delivered by the fixture runner. Skipped (and reported as skipped, never as
// passed) unless E2E_STRIPE_FIXTURE=1. This proves our code paths, not
// Stripe's page: the real hosted page stays in checkout.stripe.spec.ts.
import { expect, test } from "@playwright/test"
import type { Locale } from "./support/env"
import { T, tid } from "./support/testids"
import {
  addProductFromCatalogue,
  openCart,
  startCheckout,
} from "./support/shop"
import {
  expectCartGone,
  expectNeverPaid,
  getCart,
  orderStatus,
  waitForPaid,
} from "./support/backend"
import {
  FIXTURE_CHECKOUT_URL,
  STRIPE_FIXTURE_ENABLED,
  expireOnFixture,
  failNextCreate,
  newestSession,
  payOnFixture,
  resetFixture,
  stubFixtureCheckoutPage,
} from "./support/stripe-fixture"

test.skip(
  !STRIPE_FIXTURE_ENABLED,
  "no Stripe fixture (E2E_STRIPE_FIXTURE != 1)"
)

test.beforeEach(async ({ page }) => {
  await resetFixture()
  await stubFixtureCheckoutPage(page)
})

for (const locale of ["nl", "de"] as Locale[]) {
  test(`@mocked-stripe ${locale}: pay on the fixture, webhook makes a paid order, cart is gone`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    const { cartId, ref, token } = await startCheckout(
      page,
      locale,
      FIXTURE_CHECKOUT_URL
    )
    expect((await orderStatus(ref, token)).state).toBe("pending")

    const session = await newestSession()
    expect(session.status).toBe("open")
    const paid = await payOnFixture()
    expect(paid.webhook_status).toBe(200)

    await page.goto(session.success_url)
    await expect(tid(page, T.orderState)).toHaveAttribute(
      "data-state",
      "paid",
      { timeout: 60_000 }
    )
    const status = await waitForPaid(ref, token)
    expect(status.order!.currency_code.toLowerCase()).toBe("eur")
    expect(status.order!.total).toBe(session.amount_total / 100)
    await expect(tid(page, T.orderLine)).toHaveCount(1)
    await expectCartGone(cartId)
  })

  test(`@mocked-stripe ${locale}: cancel on the hosted page keeps the cart and is never paid`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    const { cartId, ref, token } = await startCheckout(
      page,
      locale,
      FIXTURE_CHECKOUT_URL
    )
    const session = await newestSession()
    await page.goto(session.cancel_url)
    await expect(tid(page, T.checkoutCancelled)).toBeVisible()
    const state = await expectNeverPaid(ref, token, 3_000)
    expect(["pending", "canceled", "expired"]).toContain(state)
    const cart = await getCart(cartId)
    expect(cart.completed_at).toBeNull()
    expect(cart.items).toHaveLength(1)
  })

  test(`@mocked-stripe ${locale}: an expired session is never paid and the cart survives`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    const { cartId, ref, token } = await startCheckout(
      page,
      locale,
      FIXTURE_CHECKOUT_URL
    )
    const session = await newestSession()
    expect((await expireOnFixture()).webhook_status).toBe(200)
    await page.goto(session.success_url)
    // Never "paid": the return page shows pending, failed, expired or canceled.
    await expect(tid(page, T.orderState)).not.toHaveAttribute(
      "data-state",
      "paid"
    )
    await expectNeverPaid(ref, token, 3_000)
    expect((await getCart(cartId)).completed_at).toBeNull()
  })

  test(`@mocked-stripe ${locale}: Stripe refusing the session shows an error and stays on the form`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    await failNextCreate(1)
    await expect(
      startCheckout(page, locale, FIXTURE_CHECKOUT_URL, {
        retryChangedTotal: false,
        timeoutMs: 10_000,
      })
    ).rejects.toThrow()
    await expect(tid(page, T.checkoutError)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${locale}/checkout`))
    expect(page.url()).not.toMatch(/stripe/)
  })
}
