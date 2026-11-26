// Stripe-hosted Checkout (checkout.stripe.com) in TEST mode. Selectors are
// Stripe's own and may change; a failure here first means "check Stripe's
// page", not "our code is broken". Card numbers: env.ts CARDS.
import { expect, type Page } from "@playwright/test"

export async function payWithCard(page: Page, cardNumber: string) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  // With several payment methods (e.g. iDEAL for NL) Stripe shows an accordion.
  const cardTab = page.locator('[data-testid="card-accordion-item-button"]')
  if (await cardTab.isVisible({ timeout: 5_000 }).catch(() => false))
    await cardTab.click()
  await page.locator("#cardNumber").fill(cardNumber)
  await page.locator("#cardExpiry").fill("12 / 34")
  await page.locator("#cardCvc").fill("123")
  await page.locator("#billingName").fill("Test Kunde")
  const postal = page.locator("#billingPostalCode")
  if (await postal.isVisible().catch(() => false)) await postal.fill("10115")
  await page.locator('[data-testid="hosted-payment-submit-button"]').click()
}

/** Leaves Stripe through its own back link, which points at our cancel_url. */
export async function cancelOnStripe(page: Page) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  await page.locator('a[href*="/checkout/cancelled"]').first().click()
}
