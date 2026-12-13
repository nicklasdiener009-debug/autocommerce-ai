import { hardBounceCheck } from "../container"
import { STORE_LAUNCH_MODULE } from "../../store-launch/setup"
import { MARKETING_OPS_MODULE } from "../../marketing-ops"

const store = (o: Record<string, unknown> = {}) => ({
  findStoreByChannel: jest.fn(async () => ({ id: "st_1" })),
  ...o,
})
function check(
  stores: any,
  ops: any = { isHardBounced: jest.fn(async () => true) }
) {
  return {
    ops,
    run: hardBounceCheck({
      resolve: (k: string) =>
        k === STORE_LAUNCH_MODULE
          ? stores
          : k === MARKETING_OPS_MODULE
            ? ops
            : undefined,
    }),
  }
}

describe("hardBounceCheck (B115-01)", () => {
  beforeEach(() => {
    process.env.AC_ENVIRONMENT = "test"
  })
  it("asks the marketing module with the store's subject key", async () => {
    const { run, ops } = check(store())
    expect(await run("A@Example.com", { sales_channel_id: "sc_1" })).toBe(true)
    expect(ops.isHardBounced.mock.calls[0][0]).toBe("st_1")
    expect(ops.isHardBounced.mock.calls[0][1]).toMatch(/^msub_[0-9a-f]{64}$/)
  })
  it("false without a channel, without a store or without a hash key", async () => {
    expect(
      await check(store()).run("a@example.com", { sales_channel_id: null })
    ).toBe(false)
    const none = store({ findStoreByChannel: async () => null })
    expect(
      await check(none).run("a@example.com", { sales_channel_id: "sc_1" })
    ).toBe(false)
    process.env.AC_ENVIRONMENT = "production"
    expect(
      await check(store()).run("a@example.com", { sales_channel_id: "sc_1" })
    ).toBe(false)
  })
  it("falls back to the store profile id", async () => {
    const s = store({
      findStoreByChannel: async () => null,
      getStore: async (id: string) => ({ id }),
    })
    expect(
      await check(s).run("a@example.com", { sales_channel_id: "st_9" })
    ).toBe(true)
    const bad = store({
      findStoreByChannel: async () => null,
      getStore: async () => {
        throw new Error("x")
      },
    })
    expect(
      await check(bad).run("a@example.com", { sales_channel_id: "st_9" })
    ).toBe(false)
  })
  it("B132-08 L4: a sales channel id is never looked up as a store id", async () => {
    const getStore = jest.fn(async (id: string) => ({ id }))
    const s = store({ findStoreByChannel: async () => null, getStore })
    expect(
      await check(s).run("a@example.com", { sales_channel_id: "sc_1" })
    ).toBe(false)
    expect(getStore).not.toHaveBeenCalled()
  })
})
