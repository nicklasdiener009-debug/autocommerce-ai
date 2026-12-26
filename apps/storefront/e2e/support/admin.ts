// Admin API calls for tests that need their own catalogue data. Uses the E2E
// admin user that the workflow creates; never a secret API key.
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { BACKEND_URL } from "./env"

/** apps/backend, for the in-process store-link fixture. */
const BACKEND_DIR = join(__dirname, "..", "..", "..", "backend")

export type AdminSession = { token: string }

export async function adminLogin(
  email: string,
  password: string
): Promise<AdminSession> {
  const res = await fetch(`${BACKEND_URL}/auth/user/emailpass`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  expect(res.status, "admin login").toBe(200)
  const { token } = (await res.json()) as { token: string }
  return { token }
}

export async function adminFetch<T>(
  session: AdminSession,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${session.token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as T,
  }
}

export async function adminDelete(session: AdminSession, path: string) {
  const { status } = await adminFetch(session, "DELETE", path)
  expect(status, `DELETE ${path}`).toBe(200)
}

type SourceProduct = {
  title: string
  subtitle: string | null
  description: string | null
  thumbnail: string | null
  metadata?: { ac_safety?: unknown } | null
  shipping_profile?: { id: string } | null
  sales_channels: { id: string; name: string }[]
  categories: { id: string }[]
  options: { title: string; values: { value: string }[] }[]
  variants: {
    title: string
    manage_inventory: boolean
    allow_backorder: boolean
    options: { value: string; option?: { title: string } | null }[]
    prices: {
      currency_code: string
      amount: number
      rules?: Record<string, string>
    }[]
  }[]
}

const PRODUCT_FIELDS = [
  "title",
  "subtitle",
  "description",
  "thumbnail",
  "metadata",
  "shipping_profile.id",
  "sales_channels.id",
  "sales_channels.name",
  "categories.id",
  "options.title",
  "options.values.value",
  "variants.title",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "variants.options.value",
  "variants.options.option.title",
  "variants.prices.currency_code",
  "variants.prices.amount",
  "variants.prices.rules",
].join(",")

/**
 * A published copy of a seeded product with its own handle, SKUs and gallery
 * images, so a test can change images without touching the demo product.
 * It has no stock, so it is shown but cannot be bought.
 */
/** The seeded general channel (same default as e2e/ci/publishable-key.mjs). */
const DEMO_CHANNEL = process.env.E2E_SALES_CHANNEL ?? "AutoCommerce Demo"

export async function cloneProduct(
  session: AdminSession,
  handle: string,
  copy: { handle: string; images: string[] }
): Promise<{ id: string; handle: string; title: string }> {
  const found = await adminFetch<{ products: SourceProduct[] }>(
    session,
    "GET",
    `/admin/products?handle=${encodeURIComponent(handle)}&fields=${PRODUCT_FIELDS}`
  )
  expect(found.status, `GET product ${handle}`).toBe(200)
  const src = found.body.products[0]
  expect(src, `seeded product ${handle}`).toBeTruthy()

  const title = `${src.title} (E2E ${copy.handle.slice(-6)})`
  const created = await adminFetch<{ product: { id: string } }>(
    session,
    "POST",
    "/admin/products",
    {
      title,
      handle: copy.handle,
      subtitle: src.subtitle ?? undefined,
      description: src.description ?? undefined,
      status: "published",
      thumbnail: src.thumbnail,
      // GPSR: a product without safety data is not sold or listed (B168-11).
      metadata: src.metadata?.ac_safety
        ? { ac_safety: src.metadata.ac_safety }
        : undefined,
      images: copy.images.map((url) => ({ url })),
      shipping_profile_id: src.shipping_profile?.id,
      // Only the general demo channel: a launched store's channel is managed by
      // store publication and the backend refuses it (403
      // store_channels_managed, AG-007-12); demo-mug is also sold by store B.
      sales_channels: src.sales_channels
        .filter(({ name }) => name === DEMO_CHANNEL)
        .map(({ id }) => ({ id })),
      categories: src.categories.map(({ id }) => ({ id })),
      options: src.options.map((o) => ({
        title: o.title,
        values: o.values.map((v) => v.value),
      })),
      variants: src.variants.map((v, n) => ({
        title: v.title,
        sku: `${copy.handle}-${n}`,
        // The storefront lists only variants with tracked stock; no stock
        // level is added, so nobody can buy the copy.
        manage_inventory: true,
        allow_backorder: false,
        options: Object.fromEntries(
          v.options.map((o) => [o.option?.title ?? "", o.value])
        ),
        prices: v.prices.map((p) => ({
          currency_code: p.currency_code,
          amount: p.amount,
          ...(p.rules && Object.keys(p.rules).length ? { rules: p.rules } : {}),
        })),
      })),
    }
  )
  expect(created.status, `create copy of ${handle}`).toBe(200)
  return { id: created.body.product.id, handle: copy.handle, title }
}

// Store B for the two-store journey (AG-007-10, product-lifecycle.md 7.2).
// The same body as e2e/ci/store-b-key.mjs: POST /admin/ac/stores is keyed by
// name, so both find the one store the CI step created before the build.
export const STORE_B_NAME =
  process.env.E2E_STORE_B_NAME ?? "AutoCommerce E2E Store B"

export type StoreProfile = {
  id: string
  sales_channel_id: string
  publishable_key_id: string
  price_list_id: string
  publication_enabled: boolean
  restart_required: boolean
}

export async function ensureStoreB(
  session: AdminSession,
  storefrontUrl: string
): Promise<{ store: StoreProfile; key: string }> {
  const r = await adminFetch<{ store: StoreProfile; code?: string }>(
    session,
    "POST",
    "/admin/ac/stores",
    {
      name: STORE_B_NAME,
      market: "nl",
      locales: ["nl-NL"],
      storefront_url: storefrontUrl,
    }
  )
  expect(
    [200, 201],
    `POST /admin/ac/stores (${r.body.code ?? "ok"})`
  ).toContain(r.status)
  const k = await adminFetch<{ api_key: { token: string } }>(
    session,
    "GET",
    `/admin/api-keys/${r.body.store.publishable_key_id}?fields=id,token`
  )
  expect(k.status, "GET store B's publishable key").toBe(200)
  return { store: r.body.store, key: k.body.api_key.token }
}

/** POST /admin/ac/stores/:id/prices: one store price (minor units, EUR) per variant. */
export async function setStorePrice(
  session: AdminSession,
  storeId: string,
  variantId: string,
  amountMinor: number
) {
  const r = await adminFetch<{ code?: string }>(
    session,
    "POST",
    `/admin/ac/stores/${storeId}/prices`,
    {
      prices: [{ variant_id: variantId, amount: amountMinor, currency: "eur" }],
    }
  )
  expect(r.status, `store price (${r.body.code ?? "ok"})`).toBe(200)
}

/**
 * Cost data of the e2e store-priced products. The hourly `pricing-alerts`
 * job (minute :17, FINAL-03) holds a store price that has no proposal with
 * cost data (`cost_data_missing`, add-to-cart 409 `product_not_available`),
 * which failed the store B journeys whenever a run crossed :17. Gives the
 * variant a supplier offer with a valid cost (backend fixture, in-process),
 * the store a cost profile and one proposal (never applied), then runs the
 * store's alert check so a hold raised before the proposal is resolved now.
 * Same shape as apps/backend/integration-tests/fixtures/e2e-cost-data.ts
 * (proved by integration-tests/http/store-cost-data-hold.spec.ts); keep in
 * step. Call after setStorePrice.
 */
const E2E_COST_PROFILE = {
  rule_set: {
    version: "rules-e2e-1",
    min_contribution_margin_bp: 2000,
    max_change_bp: 2000,
    min_hours_between_changes: 0,
    rounding: "none",
  },
  components: {
    supplier_shipping: { amount_minor: 0, class: "known" },
    packaging: { amount_minor: 0, class: "known" },
    return_allowance: { amount_minor: 0, class: "estimated" },
    refund_allowance: { amount_minor: 0, class: "estimated" },
    chargeback_allowance: { amount_minor: 0, class: "estimated" },
    advertising_allocation: { amount_minor: 0, class: "allocated" },
    other: { amount_minor: 0, class: "estimated" },
  },
  fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
}

export async function ensureCostData(
  session: AdminSession,
  storeId: string,
  variantId: string,
  livePriceMinor: number
) {
  execFileSync(
    "pnpm",
    [
      "exec",
      "medusa",
      "exec",
      "./integration-tests/fixtures/e2e-cost-data.ts",
      variantId,
    ],
    {
      cwd: BACKEND_DIR,
      env: { ...process.env, AC_E2E_FIXTURES: "1" },
      stdio: "pipe",
      timeout: 120_000,
    }
  )
  const base = "/admin/ac/pricing"
  const profile = await adminFetch<{ code?: string }>(
    session,
    "POST",
    `${base}/cost-profiles`,
    { store_id: storeId, ...E2E_COST_PROFILE }
  )
  expect(profile.status, `cost profile (${profile.body.code ?? "ok"})`).toBe(
    201
  )
  const proposal = await adminFetch<{ code?: string }>(
    session,
    "POST",
    `${base}/proposals`,
    {
      store_id: storeId,
      variant_id: variantId,
      mode: "admin",
      proposed_minor: livePriceMinor + 50,
      reason_code: "supplier_cost_up",
    }
  )
  expect(
    proposal.status,
    `price proposal (${proposal.body.code ?? "ok"})`
  ).toBe(201)
  const run = await adminFetch<{ code?: string }>(
    session,
    "POST",
    `${base}/alerts/run`,
    { store_id: storeId }
  )
  expect(run.status, `alerts run (${run.body.code ?? "ok"})`).toBe(200)
}

/** The sales channel IDs a product is linked to. */
export async function productChannels(
  session: AdminSession,
  handle: string
): Promise<{ id: string; channels: string[] }> {
  const r = await adminFetch<{
    products: { id: string; sales_channels: { id: string }[] }[]
  }>(
    session,
    "GET",
    `/admin/products?handle=${encodeURIComponent(handle)}&fields=id,sales_channels.id`
  )
  expect(r.status, `GET product ${handle}`).toBe(200)
  const p = r.body.products[0]
  expect(p, `product ${handle}`).toBeTruthy()
  return { id: p.id, channels: p.sales_channels.map((c) => c.id) }
}

/**
 * Links a product to a store's sales channel in-process, standing in for a
 * governed publication: Medusa's admin route refuses store-channel links
 * (403 `store_channels_managed`, AG-007-12). Runs the backend fixture
 * `integration-tests/fixtures/e2e-store-link.ts` with `medusa exec`, so it
 * needs the backend's database env, as the E2E workflow job has.
 */
export function addProductToChannel(channelId: string, productId: string) {
  execFileSync(
    "pnpm",
    [
      "exec",
      "medusa",
      "exec",
      "./integration-tests/fixtures/e2e-store-link.ts",
      channelId,
      productId,
    ],
    {
      cwd: BACKEND_DIR,
      env: { ...process.env, AC_E2E_FIXTURES: "1" },
      stdio: "pipe",
      timeout: 120_000,
    }
  )
}

type VariantAdmin = {
  id: string
  prices: { id: string; currency_code: string; amount: number }[]
  inventory_items?: { inventory_item_id: string }[]
}

async function variantAdmin(session: AdminSession, variantId: string) {
  const r = await adminFetch<{
    products: { id: string; variants: VariantAdmin[] }[]
  }>(
    session,
    "GET",
    "/admin/products?limit=100&fields=id,variants.id,variants.prices.id,variants.prices.currency_code,variants.prices.amount,variants.inventory_items.inventory_item_id"
  )
  expect(r.status, "GET products for variant admin").toBe(200)
  for (const p of r.body.products) {
    const v = p.variants.find((x) => x.id === variantId)
    if (v) return { productId: p.id, variant: v }
  }
  throw new Error(`variant ${variantId} not found in admin`)
}

/** Sets every price of a variant (major units, as Medusa stores them); returns the old prices to restore. */
export async function setVariantPrices(
  session: AdminSession,
  variantId: string,
  amount: (old: number) => number
) {
  const { productId, variant } = await variantAdmin(session, variantId)
  const old = variant.prices.map((p) => ({ ...p }))
  const put = async (list: typeof old, f: (n: number) => number) => {
    const r = await adminFetch<{ code?: string }>(
      session,
      "POST",
      `/admin/products/${productId}/variants/${variantId}`,
      {
        prices: list.map((p) => ({
          id: p.id,
          currency_code: p.currency_code,
          amount: f(p.amount),
        })),
      }
    )
    expect(r.status, `set variant price (${r.body.code ?? "ok"})`).toBe(200)
  }
  await put(old, amount)
  return () => put(old, (n) => n)
}

/** Sets the stocked quantity at the first location; returns a restore function. */
export async function setVariantStock(
  session: AdminSession,
  variantId: string,
  stocked: number
) {
  const { variant } = await variantAdmin(session, variantId)
  const itemId = variant.inventory_items?.[0]?.inventory_item_id
  expect(itemId, "variant has an inventory item").toBeTruthy()
  const lv = await adminFetch<{
    inventory_levels: { location_id: string; stocked_quantity: number }[]
  }>(session, "GET", `/admin/inventory-items/${itemId}/location-levels`)
  expect(lv.status, "GET location levels").toBe(200)
  const level = lv.body.inventory_levels[0]
  const put = async (n: number) => {
    const r = await adminFetch(
      session,
      "POST",
      `/admin/inventory-items/${itemId}/location-levels/${level.location_id}`,
      { stocked_quantity: n }
    )
    expect(r.status, "set stocked quantity").toBe(200)
  }
  await put(stocked)
  return () => put(level.stocked_quantity)
}

/** Creates a percentage promotion on items; returns its id for adminDelete. */
export async function createPercentPromotion(
  session: AdminSession,
  code: string,
  percent: number
) {
  const r = await adminFetch<{ promotion?: { id: string }; message?: string }>(
    session,
    "POST",
    "/admin/promotions",
    {
      code,
      type: "standard",
      status: "active",
      is_automatic: false,
      application_method: {
        type: "percentage",
        target_type: "items",
        allocation: "across",
        value: percent,
        currency_code: "eur",
      },
    }
  )
  expect(r.status, `create promotion (${r.body.message ?? "ok"})`).toBe(200)
  return r.body.promotion!.id
}
