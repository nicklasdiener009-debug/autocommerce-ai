// Stripe-hosted Checkout (checkout.stripe.com) in TEST mode. Selectors are
// Stripe's own and may change; a failure here first means "check Stripe's
// page", not "our code is broken". Card numbers: env.ts CARDS.
import { expect, type Page } from "@playwright/test"

/**
 * Ways Stripe shows the "card" choice when several payment methods are
 * offered (for EUR in NL/DE: iDEAL, Bancontact, Klarna...). Tried in order.
 */
const CARD_CHOICES = [
  '[data-testid="card-accordion-item-button"]',
  "#payment-method-accordion-item-title-card",
  'input[type="radio"][value="card"]',
  '[data-testid="card-tab"]',
  'button:has-text("Kaart"), button:has-text("Karte"), button:has-text("Card")',
]

/** Prints what Stripe's page offers, so selector drift is diagnosable from the CI log. */
async function describeStripePage(page: Page) {
  const info = await withTimeout(
    5_000,
    page.evaluate(() => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }
      const pick = (sel: string, f: (el: Element) => string) =>
        Array.from(document.querySelectorAll(sel))
          .filter(visible)
          .map(f)
          .slice(0, 60)
      return {
        url: location.href.replace(/#.*$/, "#…"),
        inputs: pick(
          "input, select",
          (el) =>
            `${el.tagName.toLowerCase()}#${el.id}[name=${el.getAttribute("name")}][type=${el.getAttribute("type")}]`
        ),
        testids: pick(
          "[data-testid]",
          (el) => el.getAttribute("data-testid") ?? ""
        ),
        buttons: pick("button", (el) =>
          (el.textContent ?? "").trim().slice(0, 40)
        ),
        iframes: Array.from(document.querySelectorAll("iframe")).map(
          (f) => (f.getAttribute("src") ?? "").split("?")[0]
        ),
      }
    })
  ).catch((e: Error) => ({ error: e.message }))
  console.log(`[stripe-page] ${JSON.stringify(info)}`)
}

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms)
    ),
  ])
}

async function revealCardFields(page: Page) {
  // Log what Stripe offers up front (bounded), so CI shows it even if a
  // later step times out.
  await page
    .waitForLoadState("domcontentloaded", { timeout: 15_000 })
    .catch(() => {})
  await page.waitForTimeout(2_000)
  await describeStripePage(page)
  const card = page.locator("#cardNumber")
  // Wait (bounded) for the card field or any card choice to render. Note:
  // isVisible() does not wait, and networkidle never settles on Stripe's page.
  const anyChoice = CARD_CHOICES.reduce(
    (acc, sel) => acc.or(page.locator(sel)),
    card
  )
  await anyChoice
    .first()
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => {})
  if (await card.isVisible()) return
  for (const sel of CARD_CHOICES) {
    const choice = page.locator(sel).first()
    if (await choice.isVisible()) {
      await choice.click()
      try {
        await card.waitFor({ state: "visible", timeout: 10_000 })
        return
      } catch {
        // try the next way Stripe may present the card choice
      }
    }
  }
  await describeStripePage(page)
  throw new Error(
    "Stripe Checkout: card number field not found (see [stripe-page] log line)"
  )
}

export async function payWithCard(page: Page, cardNumber: string) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  await revealCardFields(page)
  await page.locator("#cardNumber").fill(cardNumber)
  await page.locator("#cardExpiry").fill("12 / 34")
  await page.locator("#cardCvc").fill("123")
  const name = page.locator("#billingName")
  if (await name.isVisible().catch(() => false)) await name.fill("Test Kunde")
  const postal = page.locator("#billingPostalCode")
  if (await postal.isVisible().catch(() => false)) await postal.fill("10115")
  // Never opt in to Link (saving card details) in tests.
  const link = page.locator("#enableStripePass")
  if (await link.isChecked().catch(() => false)) await link.uncheck()
  const submit = page.locator('[data-testid="hosted-payment-submit-button"]')
  if (!(await submit.isVisible().catch(() => false)))
    await describeStripePage(page)
  await submit.click()
}

/** Leaves Stripe through its own back link, which points at our cancel_url. */
export async function cancelOnStripe(page: Page) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  const back = page.locator('a[href*="/checkout/cancelled"]').first()
  try {
    await back.waitFor({ state: "visible", timeout: 15_000 })
  } catch {
    await describeStripePage(page)
  }
  await back.click({ timeout: 5_000 })
}
