// B160-03: keyboard path, focus visibility, touch targets and contrast on the
// order status page with a shipped parcel (tracking link). Needs the mock
// order backend like order-status.spec.ts (E2E_MOCK_ORDER_BACKEND_PORT).
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import {
  MOCK_REF,
  MOCK_TOKEN,
  freshState,
  startMockOrderBackend,
} from "./support/mock-order-backend"
import type { Locale } from "./support/env"
import { tid } from "./support/testids"

const MOCK_PORT = Number(process.env.E2E_MOCK_ORDER_BACKEND_PORT ?? 0)
const LOCALES: Locale[] = ["nl", "de"]

async function axeTracking(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze()
  return r.violations
    .filter(
      (v) =>
        v.impact === "serious" ||
        v.impact === "critical" ||
        v.id === "target-size"
    )
    .map(
      (v) =>
        `${v.id}: ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(" | ")}`
    )
}

test.describe("order status with tracking: a11y", () => {
  test.skip(!MOCK_PORT, "set E2E_MOCK_ORDER_BACKEND_PORT (mock order backend)")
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
    test(`${locale}: tracking page has no axe violations (incl. contrast, target size)`, async ({
      page,
    }) => {
      Object.assign(state, freshState(), { shipped: true })
      await page.goto(`/${locale}/order/${MOCK_REF}/link?k=${MOCK_TOKEN}`)
      await expect(tid(page, "tracking-number")).toBeVisible()
      expect(await axeTracking(page)).toEqual([])
    })

    test(`${locale}: keyboard reaches the tracking link, focus is visible, target is 44px`, async ({
      page,
    }) => {
      Object.assign(state, freshState(), { shipped: true })
      await page.goto(`/${locale}/order/${MOCK_REF}/link?k=${MOCK_TOKEN}`)
      const link = tid(page, "track-parcel")
      await expect(link).toBeVisible()
      let reached = false
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press("Tab")
        reached = await link.evaluate((el) => el === document.activeElement)
      }
      expect(reached, "Tab reaches the tracking link").toBe(true)
      const outline = await link.evaluate((el) => {
        const s = getComputedStyle(el)
        return { w: parseFloat(s.outlineWidth), style: s.outlineStyle }
      })
      expect(outline.style).not.toBe("none")
      expect(outline.w).toBeGreaterThanOrEqual(2)
      const box = await link.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    })
  }
})
