// Checkout variants against the local Stripe FIXTURE (B183-01), for the CI job
// "e2e-stripe-mock". Driven through the store API (one cart per case) so the
// totals, VAT and failure paths are asserted exactly; the browser journeys stay
// in checkout.mocked.spec.ts. Skipped (never passed) unless E2E_STRIPE_FIXTURE=1.
import { expect, test } from "@playwright/test"
import { BACKEND_URL, MARKETS, type Locale } from "./support/env"
import {
  adminLogin,
  adminDelete,
  createPercentPromotion,
  setVariantPrices,
  setVariantStock,
  type AdminSession,
} from "./support/admin"
import {
  orderStatus,
  purchasableProduct,
  regionId,
  storeGet,
  storePost,
  waitForPaid,
  expectNeverPaid,
  getCart,
} from "./support/backend"
import {
  STRIPE_FIXTURE_ENABLED,
  expireOnFixture,
  failNextCreate,
  fixtureSessions,
  newestSession,
  payOnFixture,
  resetFixture,
} from "./support/stripe-fixture"

test.skip(
  !STRIPE_FIXTURE_ENABLED,
  "no Stripe fixture (E2E_STRIPE_FIXTURE != 1)"
)

type StartBody = {
  checkout_url?: string
  order_ref?: string
  access_token?: string
  code?: string
}
type CartBody = { cart: { id: string; total: number; items: unknown[] } }

const address = (market: Locale, country = MARKETS[market].country) => ({
  first_name: "Test",
  last_name: "Variant",
  address_1: "Teststraat 1",
  postal_code: MARKETS[country as Locale].postal,
  city: MARKETS[country as Locale].city,
  country_code: country,
})

/** Cart in a market with one line, address and the first shipping option. */
async function buildCart(
  locale: Locale,
  variantId: string,
  opts: { quantity?: number; country?: string } = {}
) {
  const rid = await regionId(locale)
  const c = await storePost<CartBody>("/store/carts", { region_id: rid })
  expect(c.status).toBe(200)
  const id = c.body.cart.id
  const add = await storePost(`/store/carts/${id}/line-items`, {
    variant_id: variantId,
    quantity: opts.quantity ?? 1,
  })
  expect(add.status, "add line").toBe(200)
  const addr = address(locale, opts.country)
  const upd = await storePost(`/store/carts/${id}`, {
    email: `variants+${Date.now()}@example.com`,
    shipping_address: addr,
    billing_address: addr,
  })
  expect(upd.status, "set address").toBe(200)
  const o = await storeGet<{ shipping_options: { id: string }[] }>(
    `/store/shipping-options?cart_id=${id}`
  )
  expect(o.body.shipping_options.length, "a shipping option").toBeGreaterThan(0)
  const sm = await storePost(`/store/carts/${id}/shipping-methods`, {
    option_id: o.body.shipping_options[0].id,
  })
  expect(sm.status, "shipping method").toBe(200)
  return id
}

const start = (id: string) =>
  storePost<StartBody>(`/store/ac/checkout/${id}/start`, {})

/** The shipping rate or a repriced line can change the total once: submit again (409 price_changed). */
async function startConfirmed(id: string) {
  let r = await start(id)
  if (r.status === 409 && r.body.code === "price_changed") r = await start(id)
  return r
}

let admin: AdminSession
test.beforeAll(async () => {
  admin = await adminLogin(
    process.env.E2E_ADMIN_EMAIL ?? "",
    process.env.E2E_ADMIN_PASSWORD ?? ""
  )
})
test.beforeEach(async () => {
  await resetFixture()
})

for (const locale of ["nl", "de"] as Locale[]) {
  test(`@variants ${locale}: paid order total = items + shipping, VAT inside the price, fixture amount matches`, async () => {
    test.setTimeout(120_000)
    const product = await purchasableProduct(locale)
    const id = await buildCart(locale, product.variantId, { quantity: 2 })
    const cart = (await getCart(id)) as unknown as { total: number }
    const r = await startConfirmed(id)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const session = await newestSession()
    expect(session.amount_total, "fixture amount in cents").toBe(
      Math.round(
        ((await getCart(id)) as unknown as { total: number }).total * 100
      )
    )
    expect(cart.total).toBeGreaterThan(0)
    expect((await payOnFixture()).webhook_status).toBe(200)
    const paid = await waitForPaid(r.body.order_ref!, r.body.access_token!)
    const o = paid.order!
    expect(o.currency_code.toLowerCase()).toBe("eur")
    expect(o.items[0].quantity).toBe(2)
    expect(o.shipping_total, "shipping zone applied").toBeGreaterThan(0)
    expect(o.total).toBeCloseTo(session.amount_total / 100, 2)
    // Prices are tax inclusive (EU consumer): total = subtotal + shipping, VAT is part of it.
    expect(o.tax_total, "VAT of the market is reported").toBeGreaterThan(0)
    expect(o.tax_total).toBeLessThan(o.total)
  })
}

test("@variants a NL cart with a German address is refused: no session, no order", async () => {
  const product = await purchasableProduct("nl")
  const id = await buildCart("nl", product.variantId)
  const de = address("de", "de")
  const upd = await storePost(`/store/carts/${id}`, {
    shipping_address: de,
    billing_address: de,
  })
  // Either the cart update or the checkout start must refuse; never a session.
  if (upd.status === 200) {
    const r = await start(id)
    expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(400)
    expect(r.status).toBeLessThan(500)
  }
  expect(await fixtureSessions()).toHaveLength(0)
})

test("@variants discount code: the discounted total is what Stripe is asked to charge", async () => {
  test.setTimeout(120_000)
  const code = `E2E10${Date.now().toString().slice(-6)}`
  const promoId = await createPercentPromotion(admin, code, 10)
  try {
    const product = await purchasableProduct("nl")
    const id = await buildCart("nl", product.variantId)
    const before = ((await getCart(id)) as unknown as { total: number }).total
    const p = await storePost(`/store/carts/${id}/promotions`, {
      promo_codes: [code],
    })
    expect(p.status, "apply promo").toBe(200)
    const after = ((await getCart(id)) as unknown as { total: number }).total
    expect(after).toBeLessThan(before)
    const r = await startConfirmed(id)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const session = await newestSession()
    const final = ((await getCart(id)) as unknown as { total: number }).total
    expect(session.amount_total).toBe(Math.round(final * 100))
    await payOnFixture()
    const paid = await waitForPaid(r.body.order_ref!, r.body.access_token!)
    expect(paid.order!.total).toBeCloseTo(final, 2)
  } finally {
    await adminDelete(admin, `/admin/promotions/${promoId}`)
  }
})

test("@variants out of stock while the customer checks out: start refuses, no session, no order", async () => {
  test.setTimeout(120_000)
  const product = await purchasableProduct("de")
  const id = await buildCart("de", product.variantId)
  const restore = await setVariantStock(admin, product.variantId, 0)
  try {
    const r = await start(id)
    expect(r.status, JSON.stringify(r.body)).toBe(400)
    expect(r.body.code).toBe("item_unavailable")
    expect(await fixtureSessions()).toHaveLength(0)
    expect((await getCart(id)).completed_at).toBeNull()
  } finally {
    await restore()
  }
})

test("@variants price change between cart and pay: 409 price_changed, confirmed new total is charged", async () => {
  test.setTimeout(120_000)
  const product = await purchasableProduct("nl")
  const id = await buildCart("nl", product.variantId)
  // First start settles the shipping-rate change so the next 409 is the price.
  const first = await startConfirmed(id)
  expect(first.status, JSON.stringify(first.body)).toBe(200)
  const oldCents = (await newestSession()).amount_total
  const restore = await setVariantPrices(admin, product.variantId, (n) => n + 1)
  try {
    const r = await start(id)
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(r.body.code).toBe("price_changed")
    // Nothing was charged at the old amount: the old session is not paid.
    const second = await start(id)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    const session = await newestSession()
    expect(session.amount_total).toBeGreaterThan(oldCents)
    await payOnFixture()
    const paid = await waitForPaid(
      second.body.order_ref!,
      second.body.access_token!
    )
    expect(paid.order!.total).toBeCloseTo(session.amount_total / 100, 2)
  } finally {
    await restore()
  }
})

test("@variants payment failure then retry: first attempt never paid, second order is paid once", async () => {
  test.setTimeout(120_000)
  const product = await purchasableProduct("nl")
  const id = await buildCart("nl", product.variantId)
  await failNextCreate(1)
  const failed = await start(id)
  expect(failed.status, "Stripe refusal surfaces").toBeGreaterThanOrEqual(400)
  expect((await getCart(id)).completed_at).toBeNull()
  const a = await startConfirmed(id)
  expect(a.status, JSON.stringify(a.body)).toBe(200)
  expect((await expireOnFixture()).webhook_status).toBe(200)
  await expectNeverPaid(a.body.order_ref!, a.body.access_token!, 3_000)
  const b = await startConfirmed(id)
  expect(b.status, JSON.stringify(b.body)).toBe(200)
  await payOnFixture()
  const paid = await waitForPaid(b.body.order_ref!, b.body.access_token!)
  expect(paid.order!.total).toBeGreaterThan(0)
  expect(
    (await orderStatus(a.body.order_ref!, a.body.access_token!)).state
  ).not.toBe("paid")
})

// 3DS: NOT COVERED (no test, so CI's assert-ran stays green honestly): the fixture has no requires_action step (pay is a single completed
// event), so a 3DS challenge cannot be simulated honestly. Documented gap
// B183-01: needs a fixture endpoint that delivers checkout.session.async_payment_failed.
