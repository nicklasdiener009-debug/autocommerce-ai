// Admin API calls for tests that need their own catalogue data. Uses the E2E
// admin user that the workflow creates; never a secret API key.
import { expect } from "@playwright/test"
import { BACKEND_URL } from "./env"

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

async function adminFetch<T>(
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
  shipping_profile?: { id: string } | null
  sales_channels: { id: string }[]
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
  "shipping_profile.id",
  "sales_channels.id",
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
      images: copy.images.map((url) => ({ url })),
      shipping_profile_id: src.shipping_profile?.id,
      sales_channels: src.sales_channels.map(({ id }) => ({ id })),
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
