import { assertStoreActive } from "../store-active"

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
