// Storefront journeys that do not pay: locale switch, mobile layout and an
// accessibility scan. They still need the seeded backend and the built
// storefront, so they run in the same E2E workflow job.
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue, openCart, productPath } from "./support/shop"
import { cartCookies, getCart, regionId } from "./support/backend"

async function expectNoSeriousA11yIssues(page: Page, name: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze()
  const serious = result.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  )
  expect(
    serious.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s)`),
    `axe serious/critical violations on ${name}`
  ).toEqual([])
}

test("locale switch on a product page keeps the page and the cart", async ({
  page,
}) => {
  const product = await addProductFromCatalogue(page, "nl")
  const { cartId } = await cartCookies(page.context())
  expect((await getCart(cartId)).region_id).toBe(await regionId("nl"))

  await tid(page, T.localeSwitch("de")).click()
  await expect(page).toHaveURL(
    new RegExp(`${productPath("de", product.handle)}$`)
  )
  await expect(tid(page, T.cartCount)).toHaveText("1")
  await expect(page.locator("html")).toHaveAttribute("lang", /^de/)

  const after = await cartCookies(page.context())
  expect(after.cartId, "same cart after the switch").toBe(cartId)
  const cart = await getCart(cartId)
  expect(
    cart.region_id,
    "cart region moved to Deutschland in the backend"
  ).toBe(await regionId("de"))
  expect(cart.items).toHaveLength(1)
})

test("adding past the cart line cap shows the limit and preserves the cart", async ({
  page,
}) => {
  await page.goto(productPath("nl", "demo-mug"))
  const add = tid(page, T.addToCart)
  const quantity = page.locator('form select[name="quantity"]:visible')
  await quantity.selectOption("10")
  await add.click()
  await expect(tid(page, T.cartCount)).toHaveText("10")
  const { cartId } = await cartCookies(page.context())

  await quantity.selectOption("1")
  await add.click()
  await expect(tid(page, "add-to-cart-limit")).toContainText("10")
  await openCart(page)
  await expect(tid(page, T.cartLine)).toHaveCount(1)
  await expect(tid(page, T.cartLineQuantity)).toHaveValue("10")
  expect((await cartCookies(page.context())).cartId).toBe(cartId)
  expect((await getCart(cartId)).items).toEqual([
    expect.objectContaining({ quantity: 10 }),
  ])
})

test("empty cart shows the empty state", async ({ page }) => {
  await page.goto("/de/cart")
  await expect(tid(page, T.cartEmpty)).toBeVisible()
  await expect(tid(page, T.checkoutButton)).toHaveCount(0)
})

test("accessibility: key pages have no serious or critical axe violations", async ({
  page,
}) => {
  await page.goto("/")
  await expectNoSeriousA11yIssues(page, "market chooser")
  const product = await addProductFromCatalogue(page, "nl")
  await expectNoSeriousA11yIssues(page, `product ${product.handle}`)
  await page.goto("/nl")
  await expectNoSeriousA11yIssues(page, "catalogue nl")
  await openCart(page)
  await expectNoSeriousA11yIssues(page, "cart")
  await tid(page, T.checkoutButton).click()
  await expect(page.locator('main').locator('[name="email"]')).toBeVisible()
  await expectNoSeriousA11yIssues(page, "checkout details")
  await page.goto("/de")
  await expectNoSeriousA11yIssues(page, "catalogue de")
})

test("checkout form: backend validation errors are shown, no redirect", async ({
  page,
}) => {
  await addProductFromCatalogue(page, "de")
  await openCart(page)
  await tid(page, T.checkoutButton).click()
  await page.locator('main').locator('[name="email"]').fill("not-an-email")
  await tid(page, T.checkoutSubmit).click()
  await expect(tid(page, T.checkoutError).first()).toBeVisible()
  await expect(page).not.toHaveURL(/checkout\.stripe\.com/)
})
