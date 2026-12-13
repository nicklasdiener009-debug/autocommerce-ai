import { assertCartInStoreMarket, assertStoreActive } from "../store-active"

const scope = (entry: unknown) =>
  ({ resolve: () => ({ findEntryByChannel: async () => entry }) }) as any

describe("assertStoreActive", () => {
  it.each(["paused", "archived"])(
    "refuses a %s store with 409",
    async (status) => {
      await expect(
        assertStoreActive(scope({ status }), "sc_a")
      ).rejects.toMatchObject({ code: "store_not_active", status: 409 })
    }
  )
  it.each(["active", "staging", "draft"])(
    "lets a %s store through",
    async (status) => {
      await expect(
        assertStoreActive(scope({ status }), "sc_a")
      ).resolves.toBeUndefined()
    }
  )
  it.each([undefined, null, "", 42])(
    "skips the lookup for a cart without a sales channel id (%p)",
    async (id) => {
      const resolve = jest.fn()
      await expect(
        assertStoreActive({ resolve } as any, id)
      ).resolves.toBeUndefined()
      expect(resolve).not.toHaveBeenCalled()
    }
  )
  it("lets a channel without a registry entry through", async () => {
    await expect(
      assertStoreActive(scope(null), "sc_a")
    ).resolves.toBeUndefined()
  })
})

describe("assertCartInStoreMarket (B133-01)", () => {
  const scopeWith = (profile: unknown) =>
    ({ resolve: () => ({ findStoreByChannel: async () => profile }) }) as any

  it("refuses a store cart in another market's region with 400 unsupported_country", async () => {
    await expect(
      assertCartInStoreMarket(scopeWith({ market: "nl" }), "sc_a", "de")
    ).rejects.toMatchObject({ code: "unsupported_country", status: 400 })
  })
  it("lets a store cart in its own market through", async () => {
    await expect(
      assertCartInStoreMarket(scopeWith({ market: "de" }), "sc_a", "de")
    ).resolves.toBeUndefined()
  })
  it("lets a channel without a store profile through", async () => {
    await expect(
      assertCartInStoreMarket(scopeWith(null), "sc_a", "de")
    ).resolves.toBeUndefined()
  })
  it("skips when the store module is not registered", async () => {
    await expect(
      assertCartInStoreMarket({ resolve: () => undefined } as any, "sc_a", "de")
    ).resolves.toBeUndefined()
  })
  it.each([undefined, null, ""])(
    "skips a cart without a channel (%p)",
    async (id) => {
      const resolve = jest.fn()
      await expect(
        assertCartInStoreMarket({ resolve } as any, id, "de")
      ).resolves.toBeUndefined()
      expect(resolve).not.toHaveBeenCalled()
    }
  )
})
