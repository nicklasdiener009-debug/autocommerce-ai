// PROMPT-006 in the browser (product-lifecycle.md section 7.1, "Images";
// risk R-030): the storefront shows a catalogue image only from its own
// /demo/*.svg files or an https host listed in CATALOGUE_IMAGE_HOSTS, and the
// image optimizer refuses everything else. Validation itself never changes
// what a customer sees; the backend HTTP suite proves that
// (integration-tests/http/validation.spec.ts).
import { expect, test } from "@playwright/test"
import { productPath } from "./support/shop"
import { T, tid } from "./support/testids"
import {
  adminDelete,
  adminLogin,
  cloneProduct,
  type AdminSession,
} from "./support/admin"

/** A host that is never listed: `.invalid` cannot resolve (RFC 2606). */
const UNLISTED = "https://images.unlisted.invalid/photos/mug.jpg"
/**
 * Optional: one host from the storefront's CATALOGUE_IMAGE_HOSTS. The test
 * only reads the rendered markup; nothing is fetched from it.
 */
const LISTED_HOST = process.env.E2E_IMAGE_HOST ?? ""
const LISTED = LISTED_HOST ? `https://${LISTED_HOST}/photos/mug.webp` : ""

const optimizer = (url: string) =>
  `/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`

test.describe("image optimizer", () => {
  for (const [name, url] of [
    ["an unlisted https host", UNLISTED],
    ["plain http", "http://images.unlisted.invalid/a.jpg"],
    ["the backend on localhost", "http://localhost:9000/health"],
    ["a cloud metadata address", "http://169.254.169.254/latest/meta-data"],
  ] as const) {
    test(`refuses ${name}`, async ({ request }) => {
      const res = await request.get(optimizer(url))
      expect(res.status(), `${url} through /_next/image`).toBe(400)
    })
  }
})

test.describe("product images", () => {
  const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? ""
  const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? ""
  test.skip(
    !ADMIN_EMAIL || !ADMIN_PASSWORD,
    "needs E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (the E2E workflow sets both)"
  )

  let admin: AdminSession
  let created: { id: string; handle: string; title: string } | null = null

  test.beforeAll(async () => {
    admin = await adminLogin(ADMIN_EMAIL, ADMIN_PASSWORD)
    created = await cloneProduct(admin, "demo-mug", {
      handle: `e2e-images-${Date.now()}`,
      images: [UNLISTED, ...(LISTED ? [LISTED] : [])],
    })
  })

  test.afterAll(async () => {
    if (created) await adminDelete(admin, `/admin/products/${created.id}`)
  })

  test("an unlisted image never reaches the page; the local one stays", async ({
    page,
  }) => {
    const response = await page.goto(productPath("nl", created!.handle))
    expect(response?.status()).toBe(200)
    await expect(tid(page, T.productTitle)).toHaveText(created!.title)
    await expect(tid(page, T.productPrice)).toContainText("€")

    const html = await page.content()
    expect(html, "unlisted host anywhere in the markup").not.toContain(
      "unlisted.invalid"
    )
    const gallery = page.getByTestId("product-detail").locator("img")
    await expect(gallery.first()).toHaveAttribute("src", "/demo/mug.svg")

    if (LISTED)
      // Next renders an allow-listed remote image through its optimizer.
      await expect(
        page.locator(
          `img[src*="/_next/image?url=${encodeURIComponent(LISTED)}"]`
        )
      ).toHaveCount(1)
  })

  test("the catalogue lists the product without the unlisted image", async ({
    page,
  }) => {
    await page.goto("/nl")
    const card = tid(page, T.productCard).filter({ hasText: created!.title })
    await expect(card.first()).toBeVisible()
    expect(await card.first().innerHTML()).not.toContain("unlisted.invalid")
  })
})
