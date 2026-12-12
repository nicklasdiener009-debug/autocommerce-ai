import { checkOrderToken } from "../requester"

// B114-05: the order's e-mail hash fails closed when the address cannot be canonicalised.
const deps = (email: string | null) => ({
  resolveAccess: async () => "cart_1",
  orderForCart: async () => ({
    order_id: "o1",
    sales_channel_id: "sc_a",
    email,
  }),
})
const input = { order_ref: "R", token: "t" }

describe("checkOrderToken e-mail hash", () => {
  it("a non-canonical order address gives a verified order with no hash (matches nothing)", async () => {
    const hash = () => {
      const e = new Error("no")
      e.name = "EmailNotCanonical"
      throw e
    }
    expect(await checkOrderToken(deps("a b@x"), input, "sc_a", hash)).toEqual({
      verified: true,
      order_id: "o1",
      email_hash: null,
    })
  })

  it("any other hashing error is not swallowed", async () => {
    const hash = () => {
      throw new Error("missing secret")
    }
    await expect(
      checkOrderToken(deps("a@x.test"), input, "sc_a", hash)
    ).rejects.toThrow("missing secret")
  })

  it("a blank address is treated as none and the hasher is not called", async () => {
    const hash = jest.fn()
    for (const e of ["", "   ", null]) {
      expect(await checkOrderToken(deps(e), input, "sc_a", hash)).toMatchObject(
        { verified: true, email_hash: null }
      )
    }
    expect(hash).not.toHaveBeenCalled()
  })
})
