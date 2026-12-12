import {
  medusaOrderForCart,
  verifyOrderAccess,
  type IdentityDeps,
} from "../identity"

const deps = (
  over: Partial<IdentityDeps> = {}
): IdentityDeps & { seen: unknown[] } => {
  const seen: unknown[] = []
  return {
    seen,
    async resolveAccess(ref, token) {
      seen.push([ref, token])
      return ref === "REF_OK_REF_OK_REF_OK_1" && token === "good"
        ? "cart_1"
        : null
    },
    async orderForCart(cart) {
      return cart === "cart_1"
        ? { order_id: "order_1", sales_channel_id: "sc_a" }
        : null
    },
    ...over,
  }
}

describe("verifyOrderAccess (5.2)", () => {
  it("verifies a valid reference and token for the case's store", async () => {
    expect(
      await verifyOrderAccess(
        deps(),
        { order_ref: "REF_OK_REF_OK_REF_OK_1", token: "good" },
        "sc_a"
      )
    ).toEqual({ verified: true, order_id: "order_1", order_email_hash: null })
  })

  it("never verifies an order number alone, a wrong token or a missing token", async () => {
    const d = deps()
    expect(
      await verifyOrderAccess(
        d,
        { order_ref: "order_1", token: undefined },
        "sc_a"
      )
    ).toEqual({ verified: false, reason: "no_access" })
    expect(
      await verifyOrderAccess(
        d,
        { order_ref: "REF_OK_REF_OK_REF_OK_1", token: "bad" },
        "sc_a"
      )
    ).toEqual({ verified: false, reason: "no_access" })
    // Every attempt went through order_access, never around it.
    expect(d.seen).toHaveLength(2)
  })

  it("refuses an order of another store and a cart without an order", async () => {
    expect(
      await verifyOrderAccess(
        deps(),
        { order_ref: "REF_OK_REF_OK_REF_OK_1", token: "good" },
        "sc_b"
      )
    ).toEqual({ verified: false, reason: "other_store" })
    expect(
      await verifyOrderAccess(
        deps({ orderForCart: async () => null }),
        { order_ref: "REF_OK_REF_OK_REF_OK_1", token: "good" },
        "sc_a"
      )
    ).toEqual({ verified: false, reason: "no_order" })
  })
})

describe("medusaOrderForCart", () => {
  it("maps cart to order through the order_cart link and reads the sales channel", async () => {
    const calls: any[] = []
    const query = {
      graph: async (c: any) => {
        calls.push(c)
        if (c.entity === "order_cart")
          return {
            data:
              c.filters.cart_id === "cart_1" ? [{ order_id: "order_1" }] : [],
          }
        return {
          data:
            c.filters.id === "order_1"
              ? [{ id: "order_1", sales_channel_id: "sc_a" }]
              : [],
        }
      },
    }
    const f = medusaOrderForCart(query)
    expect(await f("cart_1")).toEqual({
      order_id: "order_1",
      sales_channel_id: "sc_a",
      email: null,
    })
    expect(await f("cart_2")).toBeNull()
    const missingOrder = medusaOrderForCart({
      graph: async (c: any) => ({
        data: c.entity === "order_cart" ? [{ order_id: "order_x" }] : [],
      }),
    })
    expect(await missingOrder("cart_1")).toBeNull()
    const noChannel = medusaOrderForCart({
      graph: async (c: any) => ({
        data: c.entity === "order_cart" ? [{ order_id: "o" }] : [{ id: "o" }],
      }),
    })
    expect(await noChannel("cart_1")).toEqual({
      order_id: "o",
      sales_channel_id: null,
      email: null,
    })
    expect(calls[0]).toEqual({
      entity: "order_cart",
      fields: ["order_id"],
      filters: { cart_id: "cart_1" },
    })
  })
})
