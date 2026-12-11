import { beforeEach, describe, expect, it, vi } from "vitest"
import { startCheckoutAction } from "@/lib/actions"
import { emptyCheckoutState } from "@/lib/checkout-form"
import { shownCents } from "@/lib/money"
import { cartFixture } from "./fixtures"

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const { refresh, store } = vi.hoisted(() => ({
  refresh: vi.fn(),
  store: {
    retrieveCart: vi.fn(),
    updateCartDetails: vi.fn(),
    listShippingOptions: vi.fn(),
    addShippingMethod: vi.fn(),
    startCheckout: vi.fn(),
  },
}))
vi.mock("next/cache", () => ({ refresh }))
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "ac_cart" ? { value: CART } : undefined),
    set: vi.fn(),
    delete: vi.fn(),
  }),
}))
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`)
  },
}))
vi.mock("@/lib/store", () => store)

const STRIPE_URL = "https://checkout.stripe.com/c/pay/cs_test_1"
const started = `redirect ${STRIPE_URL}`
const cart = { ...cartFixture, id: CART }

/** The cart's total once the address and shipping method are stored. */
const totalAfterUpdate = (total: unknown) =>
  store.addShippingMethod.mockResolvedValue({
    ok: true,
    data: { cart: { ...cart, total } },
  })

async function submit(shownTotal?: string) {
  const form = new FormData()
  for (const [name, value] of Object.entries({
    locale: "nl",
    email: "buyer@example.com",
    first_name: "Ada",
    last_name: "Tester",
    address_1: "Teststraat 1",
    postal_code: "1012 AB",
    city: "Amsterdam",
  }))
    form.set(name, value)
  if (shownTotal !== undefined) form.set("shown_total_cents", shownTotal)
  return startCheckoutAction(emptyCheckoutState, form)
}

beforeEach(() => {
  vi.resetAllMocks()
  store.retrieveCart.mockResolvedValue({ status: "ok", cart })
  store.updateCartDetails.mockResolvedValue({ ok: true })
  store.listShippingOptions.mockResolvedValue([{ id: "so_1" }])
  store.startCheckout.mockResolvedValue({
    ok: true,
    data: {
      checkout_url: STRIPE_URL,
      order_ref: "AbCdEfGhIjKlMnOpQrStUv",
      access_token: "token_1",
    },
  })
  totalAfterUpdate(25.01)
})

describe("the customer confirms the total they saw", () => {
  it("starts checkout when the total is unchanged", async () => {
    await expect(submit("2501")).rejects.toThrow(started)
    expect(refresh).not.toHaveBeenCalled()
  })

  it.each([
    ["repriced when the address was stored", 29.9, "2990"],
    ["shipping or tax added in this step", 29.96, "2996"],
  ])(
    "%s: warns once with the page refreshed, then starts",
    async (_name, total, next) => {
      totalAfterUpdate(total)
      const state = await submit("2501")
      expect(state.formError).toBe("price_changed")
      expect(state.values.email).toBe("buyer@example.com")
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(store.startCheckout).not.toHaveBeenCalled()

      await expect(submit(next)).rejects.toThrow(started)
      expect(refresh).toHaveBeenCalledTimes(1)
    }
  )

  it.each([undefined, "", "abc", "25.01", "-2501", " 2501", "2501.0", "0x9c5"])(
    "a missing or invalid shown total (%s) is a difference",
    async (value) => {
      expect((await submit(value)).formError).toBe("price_changed")
      expect(store.startCheckout).not.toHaveBeenCalled()
    }
  )

  it("an unreadable cart total is an error, never a match", async () => {
    totalAfterUpdate(undefined)
    expect((await submit("")).formError).toBe("generic")
    expect(store.startCheckout).not.toHaveBeenCalled()
  })

  it("never sends the shown total to the backend", async () => {
    await submit("987654").catch(() => {})
    await submit("2501").catch(() => {})
    expect(store.startCheckout.mock.calls).toEqual([[CART]])
    const sent = Object.values(store).flatMap((fn) => fn.mock.calls)
    expect(JSON.stringify(sent)).not.toMatch(/987654|2501|shown_total/)
  })
})

describe("errors from checkout start", () => {
  it.each([
    ["price_changed", 1],
    ["item_unavailable", 0],
  ])("%s refreshes the page %i times", async (code, times) => {
    store.startCheckout.mockResolvedValue({ ok: false, status: 409, code })
    expect((await submit("2501")).formError).toBe(code)
    expect(refresh).toHaveBeenCalledTimes(times)
  })
})

describe("shownCents", () => {
  it.each([
    [12.95, 1295],
    [0.29, 29],
    [1.1, 110],
    ["19.99", 1999],
    [25.900000000000002, 2590],
    [0, 0],
    [null, null],
    ["x", null],
  ])("%s -> %s", (amount, cents) => {
    expect(shownCents(amount, "eur")).toBe(cents)
  })
  it("reads EUR only", () => expect(shownCents(1, "usd")).toBeNull())
})
