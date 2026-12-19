// Order status page reached from the order e-mails (AG-016-05).
//
// Real stack (always): a forged or malformed link shows no order data, the
// token does not stay in the address bar, and the request pages show no form
// without access. These need no paid order.
//
// Mock backend (only when E2E_MOCK_ORDER_BACKEND_PORT is set, with the
// storefront started against it, see e2e/support/mock-order-backend.ts): the
// full journey from the link to status, shipment tracking and the cancel and
// return requests, in both languages. The paid path itself needs Stripe and is
// covered by checkout.stripe.spec.ts.
import { expect, test } from "@playwright/test"
import {
  MOCK_EMAIL,
  MOCK_REF,
  MOCK_TOKEN,
  freshState,
  startMockOrderBackend,
} from "./support/mock-order-backend"
import type { Locale } from "./support/env"
import { T, tid } from "./support/testids"

const LOCALES: Locale[] = ["nl", "de"]
const REAL_REF = "AbCdEfGhIjKlMnOpQrStUv"
const FORGED = `l1.1900000000.${"C".repeat(43)}`

for (const locale of LOCALES) {
  test(`${locale}: a forged link shows no order data and leaves no token in the URL`, async ({
    page,
  }) => {
    await page.goto(`/${locale}/order/${REAL_REF}/link?k=${FORGED}`)
    await expect(page).toHaveURL(new RegExp(`/${locale}/order/${REAL_REF}$`))
    expect(page.url()).not.toContain("k=")
    await expect(tid(page, T.orderDisplayId)).toHaveCount(0)
    await expect(tid(page, "order-shipments")).toHaveCount(0)
    await expect(tid(page, "request-cancel")).toHaveCount(0)
  })

  test(`${locale}: a malformed link behaves like no link`, async ({ page }) => {
    await page.goto(`/${locale}/order/${REAL_REF}/link?k=not-a-token`)
    await expect(page).toHaveURL(new RegExp(`/${locale}/order/${REAL_REF}$`))
    await expect(tid(page, T.orderDisplayId)).toHaveCount(0)
  })

  test(`${locale}: the request pages show no form without access`, async ({
    page,
  }) => {
    for (const kind of ["cancel", "return"]) {
      await page.goto(`/${locale}/order/${REAL_REF}/request/${kind}`)
      await expect(tid(page, "request-form")).toHaveCount(0)
      await expect(tid(page, "request-state")).toBeVisible()
    }
    // An unknown kind renders the not-found page (streamed, so the status is 200).
    await page.goto(`/${locale}/order/${REAL_REF}/request/other`)
    await expect(tid(page, "request-form")).toHaveCount(0)
    await expect(tid(page, "request-state")).toHaveCount(0)
  })
}

const MOCK_PORT = Number(process.env.E2E_MOCK_ORDER_BACKEND_PORT ?? 0)

test.describe("order page journey on a mock backend", () => {
  test.skip(
    !MOCK_PORT,
    "set E2E_MOCK_ORDER_BACKEND_PORT and start the storefront against it"
  )
  const state = freshState()
  let server: Awaited<ReturnType<typeof startMockOrderBackend>>
  test.beforeAll(async () => {
    server = await startMockOrderBackend(MOCK_PORT, state)
  })
  test.afterAll(async () => {
    await new Promise((r) => server?.close(() => r(null)))
  })
  test.describe.configure({ mode: "serial" })

  for (const locale of LOCALES) {
    test(`${locale}: link, status, tracking and cancel request`, async ({
      page,
    }) => {
      Object.assign(state, freshState())
      const res = await page.goto(
        `/${locale}/order/${MOCK_REF}/link?k=${MOCK_TOKEN}`
      )
      expect(res?.url()).toContain(`/${locale}/order/${MOCK_REF}`)
      await expect(page).toHaveURL(new RegExp(`/${locale}/order/${MOCK_REF}$`))
      expect(page.url()).not.toContain(MOCK_TOKEN)
      await expect(tid(page, T.orderDisplayId)).toHaveText("#1042")
      await expect(tid(page, "no-shipments")).toBeVisible()
      await expect(tid(page, "request-return")).toHaveCount(0)

      await tid(page, "request-cancel").click()
      await expect(tid(page, "request-form")).toBeVisible()
      await page
        .locator('main input[name="email"]')
        .fill("someone.else@example.com")
      await tid(page, "request-submit").click()
      await expect(tid(page, "request-error")).toBeVisible()
      await page.locator('main input[name="email"]').fill(MOCK_EMAIL)
      await page.selectOption('select[name="reason"]', "changed_mind")
      await tid(page, "request-submit").click()
      await expect(tid(page, "request-state")).toHaveAttribute(
        "data-state",
        "cancellation_requested"
      )
      expect(page.url()).not.toContain(MOCK_EMAIL.replace("@", "%40"))
      const sent = state.requests.at(-1)?.body as { order: { token: string } }
      expect(sent.order.token).toBe(MOCK_TOKEN)

      await tid(page, "back-to-order").click()
      await expect(tid(page, "cancellation-requested")).toBeVisible()
      await expect(tid(page, "request-cancel")).toHaveCount(0)
    })

    test(`${locale}: shipment tracking and return request after delivery`, async ({
      page,
    }) => {
      Object.assign(state, freshState(), { shipped: true, delivered: true })
      await page.goto(`/${locale}/order/${MOCK_REF}/link?k=${MOCK_TOKEN}`)
      await expect(tid(page, "tracking-number")).toHaveText("3SMOCK123")
      await expect(tid(page, "track-parcel")).toHaveAttribute(
        "href",
        "https://tracking.example.test/3SMOCK123"
      )
      await expect(tid(page, "request-cancel")).toHaveCount(0)
      await tid(page, "request-return").click()
      await page.locator('main input[name="email"]').fill(MOCK_EMAIL)
      await page.selectOption('select[name="reason"]', "damaged")
      await tid(page, "request-submit").click()
      await expect(tid(page, "request-state")).toHaveAttribute(
        "data-state",
        "under_review"
      )
    })
  }

  test("a wrong token shows no order data", async ({ page }) => {
    await page.goto(
      `/nl/order/${MOCK_REF}/link?k=l1.1900000000.${"D".repeat(43)}`
    )
    await expect(tid(page, T.orderDisplayId)).toHaveCount(0)
  })
})
