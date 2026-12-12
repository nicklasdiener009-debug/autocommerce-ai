// Newsletter double opt-in page (AG-013-04). No Stripe and no seeded mail
// token needed: a link the backend cannot know answers the generic 400.
// The success state is covered by the unit test (mocked backend) and here by
// the result URL, which carries no token.
import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"
import { tid } from "./support/testids"

const SUBJECT = `msub_${"b".repeat(64)}`
const TOKEN = "c".repeat(40)
const link = (locale: string) =>
  `/${locale}/newsletter/confirm?store=sc_unknown&subject=${SUBJECT}&token=${TOKEN}`

for (const locale of ["nl", "de"] as const) {
  test(`${locale}: unknown link shows the generic invalid state`, async ({
    page,
  }) => {
    await page.goto(link(locale))
    await tid(page, "newsletter-submit").click()
    const state = tid(page, "newsletter-state")
    await expect(state).toHaveAttribute("data-state", "invalid")
    expect(page.url()).not.toContain(TOKEN)
    expect(page.url()).not.toContain(SUBJECT)
    await expect(page.locator("body")).not.toContainText(SUBJECT)
    await expect(page.locator("body")).not.toContainText("@")
  })

  test(`${locale}: malformed link is invalid without asking the backend`, async ({
    page,
  }) => {
    await page.goto(`/${locale}/newsletter/confirm?token=short`)
    await expect(tid(page, "newsletter-state")).toHaveAttribute(
      "data-state",
      "invalid"
    )
    await expect(tid(page, "newsletter-confirm")).toHaveCount(0)
  })

  test(`${locale}: success state, language and accessibility`, async ({
    page,
  }) => {
    await page.goto(`/${locale}/newsletter/confirm?state=success`)
    await expect(tid(page, "newsletter-state")).toHaveAttribute(
      "data-state",
      "success"
    )
    await expect(page.locator("html")).toHaveAttribute(
      "lang",
      new RegExp(`^${locale}`)
    )
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute(
      "content",
      "no-referrer"
    )
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze()
    expect(
      result.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical"
      )
    ).toEqual([])
  })
}
