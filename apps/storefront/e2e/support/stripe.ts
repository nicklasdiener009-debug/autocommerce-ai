// Stripe-hosted Checkout (checkout.stripe.com) in TEST mode. Selectors are
// Stripe's own and change over time. Since late 2026 the hosted page renders
// its payment form inside a js.stripe.com iframe ("custom_checkout"), so the
// helpers search every frame and match fields by their standard autocomplete
// tokens (cc-number, cc-exp, cc-csc, cc-name), which survive layout changes.
// A failure here first means "check Stripe's page", not "our code is broken";
// the [stripe-page] log line lists what each frame offers.
import { expect, type Frame, type Locator, type Page } from "@playwright/test"

const FIELD = {
  number:
    'input[autocomplete="cc-number"], input[name="number"], input[name="cardnumber"], #cardNumber',
  expiry:
    'input[autocomplete="cc-exp"], input[name="expiry"], input[name="exp-date"], #cardExpiry',
  cvc: 'input[autocomplete="cc-csc"], input[name="cvc"], #cardCvc',
  name: 'input[autocomplete="cc-name"], input[name="name"], input[name="billingName"], #billingName',
  postal:
    'input[autocomplete="postal-code"], input[name="postalCode"], #billingPostalCode',
}

/** Ways Stripe shows the "card" choice when several payment methods are offered. */
const CARD_CHOICE = [
  '[data-testid="card-accordion-item-button"]',
  "#payment-method-accordion-item-title-card",
  'button[value="card"]',
  '[data-value="card"]',
  'input[type="radio"][value="card"]',
  '[role="tab"][data-testid*="card"]',
].join(", ")

const SUBMIT =
  '[data-testid="payment-form-submit-button"], [data-testid="hosted-payment-submit-button"], button[type="submit"]'

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms)
    ),
  ])
}

/** Logs inputs, buttons and test ids of every frame (no values), bounded in time. */
async function describeStripePage(page: Page, when: string) {
  const frames = await Promise.all(
    page.frames().map((f) =>
      withTimeout(
        3_000,
        f.evaluate(() => {
          const visible = (el: Element) => {
            const r = (el as HTMLElement).getBoundingClientRect()
            return r.width > 0 && r.height > 0
          }
          const pick = (sel: string, fn: (el: Element) => string) =>
            Array.from(document.querySelectorAll(sel))
              .filter(visible)
              .map(fn)
              .slice(0, 40)
          return {
            frame: location.pathname.slice(0, 60),
            inputs: pick("input, select", (el) =>
              [
                el.tagName.toLowerCase(),
                el.getAttribute("name"),
                el.getAttribute("autocomplete"),
                el.getAttribute("type"),
              ].join("|")
            ),
            buttons: pick("button, [role=tab], [role=radio]", (el) =>
              (el.textContent ?? "").trim().slice(0, 30)
            ),
            testids: pick(
              "[data-testid]",
              (el) => el.getAttribute("data-testid") ?? ""
            ).slice(0, 20),
            // Visible validation or payment errors (text only, no field values).
            alerts: pick(
              '[role="alert"], [aria-invalid="true"]',
              (el) =>
                `${el.getAttribute("name") ?? el.tagName}:${(el.textContent ?? "").trim().slice(0, 80)}`
            ),
            submit: pick(
              'button[type="submit"], [data-testid="hosted-payment-submit-button"]',
              (el) =>
                `${el.getAttribute("data-testid") ?? ""}|${(el.textContent ?? "").trim().slice(0, 30)}|disabled=${(el as HTMLButtonElement).disabled}`
            ),
          }
        })
      ).catch((e: Error) => ({
        frame: f.url().split("?")[0].slice(0, 80),
        error: e.message,
      }))
    )
  )
  console.log(`[stripe-page] ${when} ${JSON.stringify(frames)}`)
}

/** First frame (main page or iframe) where `selector` is visible, polling until `timeoutMs`. */
async function findInFrames(
  page: Page,
  selector: string,
  timeoutMs: number
): Promise<Locator | null> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    for (const frame of page.frames()) {
      const loc = frame.locator(selector).first()
      if (await loc.isVisible().catch(() => false)) return loc
    }
    await page.waitForTimeout(500)
  }
  return null
}

async function fillIn(frame: Frame, selector: string, value: string) {
  const loc = frame.locator(selector).first()
  if (await loc.isVisible().catch(() => false)) await loc.fill(value)
}

async function cardFrame(page: Page): Promise<Frame> {
  let number = await findInFrames(page, FIELD.number, 20_000)
  if (!number) {
    const choice = await findInFrames(page, CARD_CHOICE, 5_000)
    if (choice) {
      await choice.click()
      number = await findInFrames(page, FIELD.number, 10_000)
    }
  }
  if (!number) {
    await describeStripePage(page, "no-card-field")
    throw new Error(
      "Stripe Checkout: card number field not found (see [stripe-page] log line)"
    )
  }
  // Locator -> its frame: re-find the frame that owns a visible number field.
  for (const frame of page.frames())
    if (
      await frame
        .locator(FIELD.number)
        .first()
        .isVisible()
        .catch(() => false)
    )
      return frame
  throw new Error("Stripe Checkout: card frame vanished")
}

export async function payWithCard(page: Page, cardNumber: string) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  const frame = await cardFrame(page)
  await frame.locator(FIELD.number).first().fill(cardNumber)
  await frame.locator(FIELD.expiry).first().fill("12 / 34")
  await frame.locator(FIELD.cvc).first().fill("123")
  // Name and postal code may live in the card frame or in another frame.
  for (const f of page.frames()) {
    await fillIn(f, FIELD.name, "Test Kunde")
    await fillIn(f, FIELD.postal, "10115")
  }
  // Never opt in to Link (saving the card with a phone number). Stripe
  // pre-ticks it and then blocks payment until a phone number is entered.
  for (const f of page.frames()) {
    const optIn = f
      .locator('input[name="linkOptIn"], #enableStripePass')
      .first()
    if (await optIn.isChecked().catch(() => false)) {
      await optIn.uncheck({ force: true })
    }
  }
  const submit = await findInFrames(page, SUBMIT, 10_000)
  if (!submit) {
    await describeStripePage(page, "no-submit")
    throw new Error(
      "Stripe Checkout: pay button not found (see [stripe-page] log line)"
    )
  }
  await submit.click()
  // Diagnostics only (no assertion: a declined card must stay on Stripe).
  const left = await page
    .waitForURL((u) => !u.hostname.endsWith("stripe.com"), { timeout: 20_000 })
    .then(() => true)
    .catch(() => false)
  if (!left) await describeStripePage(page, "after-submit")
}

/** Leaves Stripe through its own back link, which points at our cancel_url. */
export async function cancelOnStripe(page: Page) {
  await expect(page).toHaveURL(/checkout\.stripe\.com/)
  const back = page.locator('a[href*="/checkout/cancelled"]').first()
  try {
    await back.waitFor({ state: "visible", timeout: 15_000 })
  } catch {
    await describeStripePage(page, "no-back-link")
  }
  await back.click({ timeout: 5_000 })
}

/** True if a card number field appears in any frame within `timeoutMs`. */
export async function hasCardField(page: Page, timeoutMs: number) {
  return (await findInFrames(page, FIELD.number, timeoutMs)) !== null
}

/**
 * Asserts Stripe shows a card-declined error (NL, DE or EN wording) in any
 * frame, so the declined-card test proves a real attempt, not a blocked form.
 */
export async function expectCardDeclined(page: Page) {
  const declined = /geweigerd|abgelehnt|declined/i
  const end = Date.now() + 30_000
  while (Date.now() < end) {
    for (const frame of page.frames()) {
      const texts = await frame
        .locator('[role="alert"]')
        .allTextContents()
        .catch(() => [] as string[])
      if (texts.some((t) => declined.test(t))) return
    }
    await page.waitForTimeout(1_000)
  }
  await describeStripePage(page, "no-decline-message")
  throw new Error("Stripe Checkout: no card-declined message shown")
}
