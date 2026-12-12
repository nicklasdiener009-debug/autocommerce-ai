import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  addToCartAction,
  confirmNewsletterAction,
  forgetStaleCartAction,
  removeLineAction,
  startCheckoutAction,
  updateLineAction,
} from "@/lib/actions"
import { emptyCheckoutState } from "@/lib/checkout-form"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { cartFixture } from "./fixtures"

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const REF = "A".repeat(22)
const { refresh, store, jar, newsletter } = vi.hoisted(() => ({
  refresh: vi.fn(),
  store: {
    retrieveCart: vi.fn(),
    createCart: vi.fn(),
    addLineItem: vi.fn(),
    updateLineItem: vi.fn(),
    deleteLineItem: vi.fn(),
    updateCartDetails: vi.fn(),
    listShippingOptions: vi.fn(),
    addShippingMethod: vi.fn(),
    startCheckout: vi.fn(),
  },
  jar: {
    values: new Map<string, string>(),
    set: vi.fn(),
    delete: vi.fn(),
  },
  newsletter: vi.fn(),
}))
vi.mock("next/cache", () => ({ refresh }))
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.values.has(name) ? { value: jar.values.get(name) } : undefined,
    has: (name: string) => jar.values.has(name),
    set: jar.set,
    delete: jar.delete,
  }),
}))
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`)
  },
}))
vi.mock("@/lib/store", () => store)
vi.mock("@/lib/newsletter-confirm", async (orig) => ({
  ...(await orig<object>()),
  confirmNewsletter: newsletter,
}))

const cart = { ...cartFixture, id: CART }
const form = (fields: Record<string, string | undefined>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, v as string)
  return f
}
const down = () => {
  throw new BackendUnavailableError(503)
}

beforeEach(() => {
  vi.resetAllMocks()
  jar.values = new Map([["ac_cart", CART]])
  store.retrieveCart.mockResolvedValue({ status: "ok", cart })
})

describe("addToCartAction", () => {
  it("rejects a malformed variant id or quantity without calling the backend", async () => {
    for (const fields of [
      { variant_id: "../x", quantity: "1" },
      { variant_id: "variant_1", quantity: "0" },
      { variant_id: "variant_1", quantity: "abc" },
      { quantity: "1", variant_id: undefined },
    ]) {
      expect(await addToCartAction({ status: "idle" }, form(fields))).toEqual({
        status: "error",
      })
    }
    expect(store.addLineItem).not.toHaveBeenCalled()
  })

  it("adds to the existing cart and refreshes", async () => {
    store.addLineItem.mockResolvedValue({ ok: true, status: 200 })
    const res = await addToCartAction(
      { status: "idle" },
      form({ variant_id: "variant_1", quantity: "2", locale: "de" })
    )
    expect(res).toEqual({ status: "added" })
    expect(store.addLineItem).toHaveBeenCalledWith(CART, "variant_1", 2)
    expect(store.createCart).not.toHaveBeenCalled()
    expect(refresh).toHaveBeenCalled()
  })

  it("creates a cart in the visitor's market and sets the cookie when none exists", async () => {
    jar.values.clear()
    store.retrieveCart.mockResolvedValue({ status: "none" })
    store.createCart.mockResolvedValue(cart)
    store.addLineItem.mockResolvedValue({ ok: true, status: 200 })
    await addToCartAction(
      { status: "idle" },
      form({ variant_id: "variant_1", quantity: "1", locale: "de" })
    )
    expect(store.createCart).toHaveBeenCalledWith("de")
    expect(jar.set).toHaveBeenCalledWith("ac_cart", CART, expect.any(Object))
  })

  it("falls back to nl for an unknown locale", async () => {
    jar.values.clear()
    store.retrieveCart.mockResolvedValue({ status: "none" })
    store.createCart.mockResolvedValue(cart)
    store.addLineItem.mockResolvedValue({ ok: true, status: 200 })
    await addToCartAction(
      { status: "idle" },
      form({ variant_id: "variant_1", quantity: "1", locale: "fr" })
    )
    expect(store.createCart).toHaveBeenCalledWith("nl")
  })

  it("reports limit for invalid_quantity, error for other refusals and outages", async () => {
    const add = (r: unknown) => {
      store.addLineItem.mockResolvedValue(r)
      return addToCartAction(
        { status: "idle" },
        form({ variant_id: "variant_1", quantity: "1" })
      )
    }
    expect(await add({ ok: false, status: 400, code: "invalid_quantity" })).toEqual({ status: "limit" })
    expect(await add({ ok: false, status: 400, code: "other" })).toEqual({ status: "error" })
    expect(await add({ ok: false, status: 409, code: "invalid_quantity" })).toEqual({ status: "error" })
    store.addLineItem.mockImplementation(down)
    expect(
      await addToCartAction(
        { status: "idle" },
        form({ variant_id: "variant_1", quantity: "1" })
      )
    ).toEqual({ status: "error" })
    expect(refresh).not.toHaveBeenCalled()
  })

  it("errors when no cart can be created", async () => {
    jar.values.clear()
    store.retrieveCart.mockResolvedValue({ status: "none" })
    store.createCart.mockResolvedValue(null)
    expect(
      await addToCartAction(
        { status: "idle" },
        form({ variant_id: "variant_1", quantity: "1" })
      )
    ).toEqual({ status: "error" })
  })
})

describe("updateLineAction and removeLineAction", () => {
  it("updates a line and refreshes", async () => {
    store.updateLineItem.mockResolvedValue({ ok: true })
    await updateLineAction(form({ line_id: "item_1", quantity: "3" }))
    expect(store.updateLineItem).toHaveBeenCalledWith(CART, "item_1", 3)
    expect(refresh).toHaveBeenCalled()
  })

  it("redirects to the localised cart error when the update is refused", async () => {
    store.updateLineItem.mockResolvedValue({ ok: false })
    await expect(
      updateLineAction(form({ line_id: "item_1", quantity: "3", locale: "de" }))
    ).rejects.toThrow("redirect /de/cart?error=update")
  })

  it("redirects on a bad line id, a missing cookie and an outage", async () => {
    await expect(
      updateLineAction(form({ line_id: "a/b", quantity: "1" }))
    ).rejects.toThrow("redirect /nl/cart?error=update")
    jar.values.clear()
    await expect(
      updateLineAction(form({ line_id: "item_1", quantity: "1" }))
    ).rejects.toThrow("redirect /nl/cart?error=update")
    jar.values = new Map([["ac_cart", CART]])
    store.updateLineItem.mockImplementation(down)
    await expect(
      updateLineAction(form({ line_id: "item_1", quantity: "1" }))
    ).rejects.toThrow("redirect /nl/cart?error=update")
  })

  it("removes a line, and redirects when removal fails", async () => {
    store.deleteLineItem.mockResolvedValue({ ok: true })
    await removeLineAction(form({ line_id: "item_1" }))
    expect(store.deleteLineItem).toHaveBeenCalledWith(CART, "item_1")
    expect(refresh).toHaveBeenCalledTimes(1)
    store.deleteLineItem.mockResolvedValue({ ok: false })
    await expect(
      removeLineAction(form({ line_id: "item_1", locale: "de" }))
    ).rejects.toThrow("redirect /de/cart?error=update")
    store.deleteLineItem.mockImplementation(down)
    await expect(removeLineAction(form({ line_id: "item_1" }))).rejects.toThrow(
      "redirect /nl/cart?error=update"
    )
  })

  it("treats an unchanged over-limit quantity as success", async () => {
    store.retrieveCart.mockResolvedValue({
      status: "ok",
      cart: { ...cart, items: [{ ...cart.items![0], id: "item_1", quantity: 12 }] },
    })
    await updateLineAction(form({ line_id: "item_1", quantity: "12" }))
    expect(store.updateLineItem).not.toHaveBeenCalled()
    expect(refresh).toHaveBeenCalled()
  })
})

describe("forgetStaleCartAction", () => {
  it("keeps the cookie while the cart exists or the backend is down", async () => {
    await forgetStaleCartAction()
    store.retrieveCart.mockImplementation(down)
    await forgetStaleCartAction()
    expect(jar.delete).not.toHaveBeenCalled()
  })

  it("deletes the cookie for a missing/completed cart or an invalid id", async () => {
    store.retrieveCart.mockResolvedValue({ status: "missing" })
    await forgetStaleCartAction()
    expect(jar.delete).toHaveBeenCalledWith("ac_cart")
    jar.delete.mockClear()
    jar.values = new Map([["ac_cart", "bad id!"]])
    await forgetStaleCartAction()
    expect(jar.delete).toHaveBeenCalledWith("ac_cart")
  })
})

describe("startCheckoutAction steps", () => {
  const address = {
    locale: "de",
    email: "buyer@example.com",
    first_name: "Ada",
    last_name: "Tester",
    address_1: "Teststrasse 1",
    postal_code: "10115",
    city: "Berlin",
  }
  const total = (c: unknown) => ({ ok: true, data: { cart: c } })
  beforeEach(() => {
    store.updateCartDetails.mockResolvedValue({ ok: true })
    store.listShippingOptions.mockResolvedValue([{ id: "so_1" }, { id: "so_2" }])
    store.addShippingMethod.mockResolvedValue(
      total({ ...cart, total: 25.01, currency_code: "eur" })
    )
    store.startCheckout.mockResolvedValue({
      ok: true,
      data: {
        checkout_url: "https://checkout.stripe.com/c/pay/cs_test_1",
        order_ref: REF,
        access_token: "tok_" + "x".repeat(20),
      },
    })
  })
  const run = (extra: Record<string, string> = {}) =>
    startCheckoutAction(
      emptyCheckoutState,
      form({ ...address, shown_total_cents: "2501", ...extra })
    )

  it("returns field errors without touching the backend", async () => {
    const res = await run({ email: "nope", postal_code: "1" })
    expect(res.fieldErrors).toMatchObject({
      email: "invalid_email",
      postal_code: "invalid_postal_code",
    })
    expect(store.retrieveCart).not.toHaveBeenCalled()
  })

  it("sends the German market country and uses the first shipping option", async () => {
    await expect(run()).rejects.toThrow("redirect https://checkout.stripe.com")
    expect(store.updateCartDetails.mock.calls[0][1].shipping_address.country_code).toBe("de")
    expect(store.addShippingMethod).toHaveBeenCalledWith(CART, "so_1")
  })

  it("stores the order token cookie and the index for the return page", async () => {
    await run().catch(() => {})
    const names = jar.set.mock.calls.map((c) => c[0])
    expect(names).toContain(`ac_order_${REF}`)
    expect(names).toContain("ac_orders")
  })

  it("maps cart and address failures", async () => {
    store.retrieveCart.mockResolvedValue({ status: "missing" })
    expect((await run()).formError).toBe("invalid_cart")
    store.retrieveCart.mockResolvedValue({ status: "ok", cart: { ...cart, items: [] } })
    expect((await run()).formError).toBe("invalid_cart")
    store.retrieveCart.mockResolvedValue({ status: "ok", cart })
    store.updateCartDetails.mockResolvedValue({ ok: false, code: "unsupported_country" })
    expect((await run()).formError).toBe("unsupported_country")
    store.updateCartDetails.mockResolvedValue({ ok: false })
    expect((await run()).formError).toBe("invalid_address")
  })

  it("maps missing shipping to no_shipping_method", async () => {
    store.listShippingOptions.mockResolvedValue([])
    expect((await run()).formError).toBe("no_shipping_method")
    store.listShippingOptions.mockResolvedValue([{ id: "so_1" }])
    store.addShippingMethod.mockResolvedValue({ ok: false })
    expect((await run()).formError).toBe("no_shipping_method")
  })

  it.each([
    ["store_not_active", 409],
    ["item_unavailable", 409],
    ["payment_pending", 409],
    ["rate_limited", 429],
    ["below_store_price", 409],
    ["product_not_available", 409],
  ])("shows the backend start error %s (%i)", async (code, status) => {
    store.startCheckout.mockResolvedValue({ ok: false, status, code })
    const res = await run()
    const known = code !== "below_store_price" && code !== "product_not_available"
    expect(res.formError).toBe(known ? code : "generic")
    expect(jar.set).not.toHaveBeenCalled()
  })

  it("never follows a non-Stripe URL or an invalid order ref", async () => {
    const data = {
      checkout_url: "https://evil.example/pay",
      order_ref: REF,
      access_token: "t",
    }
    store.startCheckout.mockResolvedValue({ ok: true, data })
    expect((await run()).formError).toBe("generic")
    store.startCheckout.mockResolvedValue({
      ok: true,
      data: { ...data, checkout_url: "https://checkout.stripe.com/x", order_ref: "../x" },
    })
    expect((await run()).formError).toBe("generic")
    expect(jar.set).not.toHaveBeenCalled()
  })

  it("keeps the typed values and shows backend_unavailable during an outage", async () => {
    store.retrieveCart.mockImplementation(down)
    const res = await run()
    expect(res.formError).toBe("backend_unavailable")
    expect(res.values.email).toBe("buyer@example.com")
  })

  it("rethrows unexpected errors", async () => {
    store.retrieveCart.mockRejectedValue(new Error("boom"))
    await expect(run()).rejects.toThrow("boom")
  })
})

describe("confirmNewsletterAction", () => {
  it("redirects with the state only, never the token", async () => {
    newsletter.mockResolvedValue("confirmed")
    const token = "t".repeat(32)
    await expect(
      confirmNewsletterAction(
        form({ locale: "de", store: "store_1", subject: "sub_1", token })
      )
    ).rejects.toThrow(/^redirect \/de\/newsletter\/confirm\?state=\w+$/)
  })

  it("reports invalid for missing parameters", async () => {
    await expect(confirmNewsletterAction(form({}))).rejects.toThrow(
      "redirect /nl/newsletter/confirm?state=invalid"
    )
    expect(newsletter).not.toHaveBeenCalled()
  })
})
