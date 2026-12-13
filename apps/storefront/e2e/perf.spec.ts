// Performance baseline samples (docs/operations/performance-baseline.md).
// Backend timings are measured from the Playwright process with plain fetch
// on the same CI runner, so they include no browser time. Numbers are x86
// GitHub-hosted runner numbers, not production numbers.
import { expect, test } from "@playwright/test"
import { BACKEND_URL, MARKETS, STRIPE_ENABLED } from "./support/env"
import {
  purchasableProduct,
  regionId,
  storeGet,
  storePost,
} from "./support/backend"
import { recordTiming } from "./support/perf"

const N = 10

test("perf: catalogue, product and cart-add response times", async () => {
  test.setTimeout(120_000)
  const rid = await regionId("nl")
  const product = await purchasableProduct("nl")
  for (let i = 0; i < N; i++) {
    const list = await storeGet(
      `/store/products?region_id=${rid}&limit=12&fields=*variants.calculated_price`
    )
    expect(list.status).toBe(200)
    recordTiming("api.catalogue_list", list.ms, { i })
    const one = await storeGet(
      `/store/products?handle=${product.handle}&region_id=${rid}&fields=*variants.calculated_price`
    )
    expect(one.status).toBe(200)
    recordTiming("api.product_by_handle", one.ms, { i })
    const cart = await storePost<{ cart: { id: string } }>("/store/carts", {
      region_id: rid,
    })
    expect(cart.status).toBe(200)
    recordTiming("api.cart_create", cart.ms, { i })
    const add = await storePost(
      `/store/carts/${cart.body.cart.id}/line-items`,
      { variant_id: product.variantId, quantity: 1 }
    )
    expect(add.status).toBe(200)
    recordTiming("api.cart_add_line", add.ms, { i })
  }
})

test("perf: storefront page response (server timing from the browser)", async ({
  page,
}) => {
  const product = await purchasableProduct("nl")
  for (const path of ["/", "/nl", `/nl/products/${product.handle}`, "/de"]) {
    for (let i = 0; i < 5; i++) {
      await page.goto(path)
      const nav = await page.evaluate(() => {
        const e = performance.getEntriesByType(
          "navigation"
        )[0] as PerformanceNavigationTiming
        return {
          ttfb: e.responseStart - e.requestStart,
          load: e.loadEventEnd - e.startTime,
        }
      })
      recordTiming("page.ttfb", nav.ttfb, { path, i })
      recordTiming("page.load", nav.load, { path, i })
    }
  }
})

test("perf: checkout start (creates a Stripe test Checkout Session)", async () => {
  test.skip(!STRIPE_ENABLED, "needs Stripe test mode")
  test.setTimeout(120_000)
  const rid = await regionId("de")
  const product = await purchasableProduct("de")
  for (let i = 0; i < 5; i++) {
    const { body } = await storePost<{ cart: { id: string } }>("/store/carts", {
      region_id: rid,
    })
    const id = body.cart.id
    await storePost(`/store/carts/${id}/line-items`, {
      variant_id: product.variantId,
      quantity: 1,
    })
    const address = {
      first_name: "Perf",
      last_name: "Test",
      address_1: "Teststraße 1",
      postal_code: MARKETS.de.postal,
      city: MARKETS.de.city,
      country_code: "de",
    }
    const upd = await storePost(`/store/carts/${id}`, {
      email: `perf-${i}@example.com`,
      shipping_address: address,
      billing_address: address,
    })
    expect(upd.status).toBe(200)
    const opts = await storeGet<{ shipping_options: { id: string }[] }>(
      `/store/shipping-options?cart_id=${id}`
    )
    expect(opts.body.shipping_options.length).toBeGreaterThan(0)
    await storePost(`/store/carts/${id}/shipping-methods`, {
      option_id: opts.body.shipping_options[0].id,
    })
    let start = await storePost<{ checkout_url?: string; code?: string }>(
      `/store/ac/checkout/${id}/start`,
      {}
    )
    // The shipping rate (D-045) changes the total once: the first start may
    // answer 409 price_changed, and the customer submits again.
    if (start.status === 409 && start.body.code === "price_changed")
      start = await storePost<{ checkout_url?: string; code?: string }>(
        `/store/ac/checkout/${id}/start`,
        {}
      )
    expect(
      start.status,
      `checkout start against ${BACKEND_URL}: ${JSON.stringify(start.body)}`
    ).toBe(200)
    expect(start.body.checkout_url).toMatch(
      /^https:\/\/checkout\.stripe\.com\//
    )
    recordTiming("api.checkout_start", start.ms, { i })
  }
})
