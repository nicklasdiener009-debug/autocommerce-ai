import { refuseStoreCartPromotion } from "../promotion-price-floor"

function run(opts: {
  channel: string | null
  stores: string[]
  fail?: boolean
}) {
  const scope = {
    resolve: (key: string) =>
      key === "query"
        ? {
            graph: async () => {
              if (opts.fail) throw new Error("db")
              return { data: [{ id: "c1", sales_channel_id: opts.channel }] }
            },
          }
        : {
            listStores: async () =>
              opts.stores.map((s) => ({ sales_channel_id: s })),
          },
  }
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  return refuseStoreCartPromotion(
    { scope, params: { id: "c1" } } as any,
    res,
    next
  ).then(() => ({ res, next }))
}

describe("refuseStoreCartPromotion (AG-007-20b)", () => {
  it("refuses a store-channel cart before anything is applied", async () => {
    const { res, next } = await run({ channel: "sc1", stores: ["sc1"] })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe("below_store_price")
  })
  it("lets a non-store cart through", async () => {
    const { res, next } = await run({ channel: "other", stores: ["sc1"] })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })
  it("fails closed when the lookup fails", async () => {
    const { res, next } = await run({
      channel: "sc1",
      stores: ["sc1"],
      fail: true,
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(500)
  })
})
