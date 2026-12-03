import { describe, expect, it, vi } from "vitest"
import { addToCartAction } from "@/lib/actions"
import { isUnchangedOverLimitQuantity } from "@/lib/cart-quantity"

const { addItem, refresh } = vi.hoisted(() => ({
  addItem: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock("next/cache", () => ({ refresh }))
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "cart_a" }) }),
}))
vi.mock("@/lib/store", () => ({
  retrieveCart: async () => ({
    status: "ok",
    cart: {
      id: "cart_a",
      items: [
        { variant_id: "variant_a", quantity: 10, metadata: { gift: true } },
      ],
    },
  }),
  addLineItem: addItem,
}))

async function addOne() {
  const form = new FormData()
  form.set("variant_id", "variant_a")
  form.set("quantity", "1")
  return addToCartAction({ status: "idle" }, form)
}

describe("cart line quantity limits", () => {
  it("allows the API to create a line distinct from a full line", async () => {
    addItem.mockResolvedValue({ ok: true })
    expect(await addOne()).toEqual({ status: "added" })
    expect(addItem).toHaveBeenLastCalledWith("cart_a", "variant_a", 1)
    expect(refresh).toHaveBeenCalled()
  })

  it.each([
    [400, "invalid_quantity", "limit"],
    [400, "invalid_data", "error"],
    [500, "invalid_quantity", "error"],
  ] as const)(
    "maps backend response %s / %s to %s",
    async (status, code, expected) => {
      addItem.mockResolvedValue({ ok: false, status, code })
      expect(await addOne()).toEqual({ status: expected })
    }
  )

  it("allows an unchanged legacy over-limit line to remain visible while it can be reduced", () => {
    expect(isUnchangedOverLimitQuantity("13", 13)).toBe(true)
    expect(isUnchangedOverLimitQuantity("14", 13)).toBe(false)
    expect(isUnchangedOverLimitQuantity("10", 13)).toBe(false)
    expect(isUnchangedOverLimitQuantity("10", 10)).toBe(false)
  })
})
