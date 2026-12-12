import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { jar, store } = vi.hoisted(() => ({
  jar: { values: new Map<string, string>(), set: vi.fn() },
  store: {
    retrieveCart: vi.fn(),
    setCartRegion: vi.fn(),
    getLocalisedTitles: vi.fn(),
    getOrderStatus: vi.fn(),
  },
}))
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) =>
      jar.values.has(n) ? { value: jar.values.get(n) } : undefined,
    set: jar.set,
  }),
  headers: async () => new Headers(),
}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/nl/products/demo-mug",
  useSearchParams: () => new URLSearchParams("a=1"),
}))
vi.mock("@/lib/store", () => store)

import { LocaleSwitcher } from "@/components/LocaleSwitcher"
import { ProductGrid } from "@/components/ProductGrid"
import { CartContents } from "@/components/CartContents"
import { POST } from "@/app/switch-market/route"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { toCartView } from "@/lib/cart"
import { toProductView } from "@/lib/catalogue"
import { loadCart } from "@/lib/cart-page"
import { loadOrderStatus } from "@/lib/order-page"
import { formatMoney } from "@/lib/money"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { cartFixture, mugProduct, orderFixture } from "./fixtures"

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const REF = "B".repeat(22)
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

beforeEach(() => {
  vi.resetAllMocks()
  jar.values = new Map()
})

describe("/switch-market", () => {
  const post = (
    fields: Record<string, string>,
    headers: Record<string, string> = { origin: "http://shop.test" }
  ) => {
    const body = new URLSearchParams(fields)
    return POST(
      new Request("http://shop.test/switch-market", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
        body,
      })
    )
  }

  it("refuses cross-origin and header-less posts without side effects", async () => {
    expect(
      (await post({ to: "de" }, { origin: "http://evil.test" })).status
    ).toBe(403)
    expect((await post({ to: "de" }, {})).status).toBe(403)
    expect(jar.set).not.toHaveBeenCalled()
  })

  it("accepts Sec-Fetch-Site same-origin when Origin is absent", async () => {
    const res = await post(
      { to: "de", path: "/nl" },
      { "sec-fetch-site": "same-origin" }
    )
    expect(res.status).toBe(303)
  })

  it("switches nl to de keeping path, query and anchor, and sets the cookie", async () => {
    const res = await post({ to: "de", path: "/nl/products/demo-mug?a=1#x" })
    expect(res.status).toBe(303)
    expect(res.headers.get("Location")).toBe("/de/products/demo-mug?a=1#x")
    expect(jar.set).toHaveBeenCalledWith("ac_locale", "de", expect.any(Object))
  })

  it("moves an existing cart to the new region only when the cart is still open", async () => {
    jar.values.set("ac_cart", CART)
    store.retrieveCart.mockResolvedValue({ status: "ok", cart: cartFixture })
    await post({ to: "de", path: "/nl" })
    expect(store.setCartRegion).toHaveBeenCalledWith(CART, "de")
    store.setCartRegion.mockClear()
    store.retrieveCart.mockResolvedValue({ status: "missing" })
    await post({ to: "nl", path: "/de" })
    expect(store.setCartRegion).not.toHaveBeenCalled()
  })

  it("still switches language when the backend is down, rethrows other errors", async () => {
    jar.values.set("ac_cart", CART)
    store.retrieveCart.mockRejectedValue(new BackendUnavailableError())
    const res = await post({ to: "de", path: "/nl/cart" })
    expect(res.headers.get("Location")).toBe("/de/cart")
    store.retrieveCart.mockRejectedValue(new Error("boom"))
    await expect(post({ to: "de", path: "/nl" })).rejects.toThrow("boom")
  })

  it("never redirects off-site and ignores unknown locales and bad cart ids", async () => {
    for (const path of [
      "//evil.test",
      "https://evil.test",
      "/\\evil.test",
      "/nl\r\nx: y",
    ]) {
      const res = await post({ to: "de", path })
      expect(res.headers.get("Location")).toBe("/de")
    }
    expect(
      (await post({ to: "fr", path: "/nl" })).headers.get("Location")
    ).toBe("/")
    jar.values.set("ac_cart", "bad id!")
    await post({ to: "de", path: "/nl" })
    expect(store.retrieveCart).not.toHaveBeenCalled()
  })
})

describe("LocaleSwitcher", () => {
  it("posts to /switch-market with the current path and one button per other locale", () => {
    const html = renderToStaticMarkup(
      <LocaleSwitcher
        current="nl"
        groupLabel="Taal"
        currentLabel="Nederlands"
        options={[
          { locale: "de", label: "Deutsch", ariaLabel: "Wissel naar Deutsch" },
        ]}
      />
    )
    expect(html).toContain('action="/switch-market"')
    expect(html).toContain('method="post"')
    expect(html).toContain('name="path" value="/nl/products/demo-mug?a=1"')
    expect(html).toContain('value="de"')
    expect(html).toContain('name="to"')
    expect(html).toContain('lang="de"')
    expect(html).toContain('aria-label="Wissel naar Deutsch"')
    expect(html).not.toContain('value="nl"')
  })
})

describe("price display (no discount display)", () => {
  const withDiscount = {
    ...mugProduct,
    variants: [
      {
        ...mugProduct.variants![0],
        calculated_price: {
          calculated_amount: 9.99,
          original_amount: 12.5,
          currency_code: "eur",
          calculated_price: { price_list_type: "sale" },
        },
      },
    ],
  } as unknown as typeof mugProduct

  it("shows the calculated price only; no old price, strike-through or discount wording", () => {
    for (const locale of ["nl", "de"] as const) {
      const dict = locale === "nl" ? nl : de
      const html = renderToStaticMarkup(
        <ProductGrid
          locale={locale}
          dict={dict}
          products={[toProductView(withDiscount)!]}
        />
      )
      expect(html).toContain(formatMoney(9.99, "eur", locale))
      expect(html).not.toContain(formatMoney(12.5, "eur", locale))
      expect(html).not.toMatch(
        /<(s|del|strike)[\s>]|line-through|korting|rabatt|sale|aanbieding|angebot/i
      )
    }
  })

  it("cart shows the backend total unchanged and no discount line", () => {
    const html = renderToStaticMarkup(
      <CartContents
        locale="nl"
        dict={nl}
        cart={toCartView(cartFixture, undefined, () => null)}
        notice={null}
        updateAction={async () => {}}
        removeAction={async () => {}}
      />
    )
    expect(html).not.toMatch(/<(s|del)[\s>]|korting|discount/i)
    expect(text(html)).toContain(
      formatMoney(25.01, "eur", "nl")!.replace(/ /g, " ")
    )
  })
})

describe("loadCart", () => {
  it("no cookie: empty cart, not stale", async () => {
    expect(await loadCart("nl")).toEqual({
      kind: "cart",
      cart: null,
      stale: false,
    })
  })
  it("invalid cookie or missing cart: stale", async () => {
    jar.values.set("ac_cart", "bad id!")
    expect(await loadCart("nl")).toEqual({
      kind: "cart",
      cart: null,
      stale: true,
    })
    jar.values.set("ac_cart", CART)
    store.retrieveCart.mockResolvedValue({ status: "missing" })
    expect(await loadCart("de")).toEqual({
      kind: "cart",
      cart: null,
      stale: true,
    })
  })
  it("open cart renders even if localised titles fail", async () => {
    jar.values.set("ac_cart", CART)
    store.retrieveCart.mockResolvedValue({ status: "ok", cart: cartFixture })
    store.getLocalisedTitles.mockRejectedValue(new Error("x"))
    const res = await loadCart("de")
    expect(res.kind === "cart" && res.cart?.lines.length).toBe(
      cartFixture.items!.length
    )
    expect(store.retrieveCart).toHaveBeenCalledWith(CART, "de")
  })
})

describe("loadOrderStatus (Stripe return)", () => {
  it("invalid ref or no cookie: no_access without asking the backend", async () => {
    expect(await loadOrderStatus("../x")).toEqual({
      kind: "status",
      view: "no_access",
      ref: null,
    })
    expect(await loadOrderStatus(REF)).toEqual({
      kind: "status",
      view: "no_access",
      ref: REF,
    })
    expect(store.getOrderStatus).not.toHaveBeenCalled()
  })
  it("the Stripe success URL proves nothing: pending/failed come from the backend only", async () => {
    jar.values.set(`ac_order_${REF}`, "tok")
    store.getOrderStatus.mockResolvedValue({ state: "pending" })
    expect(((await loadOrderStatus(REF)) as { view: string }).view).toBe(
      "pending"
    )
    store.getOrderStatus.mockResolvedValue({ state: "failed" })
    expect(((await loadOrderStatus(REF)) as { view: string }).view).toBe(
      "failed"
    )
    expect(store.getOrderStatus).toHaveBeenCalledWith(REF, "tok")
  })
  it("paid shows the order; paid without order stays pending; other states hide it", async () => {
    jar.values.set(`ac_order_${REF}`, "tok")
    store.getOrderStatus.mockResolvedValue({
      state: "paid",
      order: orderFixture,
    })
    const paid = await loadOrderStatus(REF)
    expect(paid).toMatchObject({ view: "paid", order: orderFixture })
    store.getOrderStatus.mockResolvedValue({ state: "paid" })
    expect(await loadOrderStatus(REF)).toMatchObject({
      view: "pending",
      order: undefined,
    })
    store.getOrderStatus.mockResolvedValue({
      state: "expired",
      order: orderFixture,
    })
    expect(await loadOrderStatus(REF)).toMatchObject({
      view: "expired",
      order: undefined,
    })
  })
  it("outage is unavailable (retry), unknown errors propagate", async () => {
    jar.values.set(`ac_order_${REF}`, "tok")
    store.getOrderStatus.mockRejectedValue(new BackendUnavailableError())
    expect(await loadOrderStatus(REF)).toEqual({ kind: "unavailable" })
    store.getOrderStatus.mockRejectedValue(new Error("boom"))
    await expect(loadOrderStatus(REF)).rejects.toThrow("boom")
  })
})
