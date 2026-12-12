// B106-02: axe at 375px and desktop on pages that need no backend data,
// including WCAG 2.2 target-size (footer legal links, checkout links).
import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"

const PAGES = [
  "/",
  "/nl/cart",
  "/de/legal/withdrawal",
  "/nl/legal/imprint",
  "/nl/service/cancel",
  "/nl/checkout/cancelled",
]

for (const [name, width] of [
  ["mobile", 375],
  ["desktop", 1280],
] as const) {
  test(`axe target-size and contrast: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    for (const path of PAGES) {
      await page.goto(path)
      await expect(page.locator("main h1").first()).toBeVisible()
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze()
      const bad = result.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)
      expect(bad, `${path} at ${width}px`).toEqual([])
    }
  })
}
