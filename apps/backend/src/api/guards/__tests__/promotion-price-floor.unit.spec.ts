import {
  refuseStoreCartPromoCodesInBody,
  refuseStoreCartPromotion,
} from "../promotion-price-floor"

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

describe("refuseStoreCartPromoCodesInBody (B133-01)", () => {
  function call(opts: {
    body: unknown
    id?: string
    cart?: { sales_channel_id: string | null } | null
    keyChannels?: string[]
    stores?: string[]
    fail?: boolean
  }) {
    const scope = {
      resolve: (key: string) =>
        key === "query"
          ? {
              graph: async () => {
                if (opts.fail) throw new Error("db")
                return { data: opts.cart ? [{ id: "c1", ...opts.cart }] : [] }
              },
            }
          : {
              listStores: async () =>
                (opts.stores ?? ["sc1"]).map((s) => ({ sales_channel_id: s })),
            },
    }
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    const next = jest.fn()
    return refuseStoreCartPromoCodesInBody(
      {
        scope,
        body: opts.body,
        params: opts.id ? { id: opts.id } : {},
        publishable_key_context: { sales_channel_ids: opts.keyChannels ?? [] },
      } as any,
      res,
      next
    ).then(() => ({ res, next }))
  }

  it.each([[{}], [{ promo_codes: [] }], [undefined]])(
    "passes a body without codes (%p)",
    async (body) => {
      const { next, res } = await call({ body, id: "c1", fail: true })
      expect(next).toHaveBeenCalled()
      expect(res.status).not.toHaveBeenCalled()
    }
  )
  it("refuses codes on update of a store cart", async () => {
    const { next, res } = await call({
      body: { promo_codes: ["X"] },
      id: "c1",
      cart: { sales_channel_id: "sc1" },
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe("below_store_price")
  })
  it("refuses a non-array promo_codes too (fails closed)", async () => {
    const { res } = await call({
      body: { promo_codes: "X" },
      id: "c1",
      cart: { sales_channel_id: "sc1" },
    })
    expect(res.status).toHaveBeenCalledWith(409)
  })
  it("passes codes on update of a cart outside every store", async () => {
    const { next } = await call({
      body: { promo_codes: ["X"] },
      id: "c1",
      cart: { sales_channel_id: "other" },
    })
    expect(next).toHaveBeenCalled()
  })
  it("leaves an unknown cart to Medusa's 404", async () => {
    const { next } = await call({ body: { promo_codes: ["X"] }, id: "nope" })
    expect(next).toHaveBeenCalled()
  })
  it("refuses codes on create in the key's store channel", async () => {
    const { res } = await call({
      body: { promo_codes: ["X"] },
      keyChannels: ["sc1"],
    })
    expect(res.status).toHaveBeenCalledWith(409)
  })
  it("refuses codes on create when no channel resolves", async () => {
    const { res } = await call({
      body: { promo_codes: ["X"] },
      keyChannels: ["a", "b"],
    })
    expect(res.status).toHaveBeenCalledWith(409)
  })
  it("passes codes on create in a channel outside every store", async () => {
    const { next } = await call({
      body: { promo_codes: ["X"], sales_channel_id: "other" },
      keyChannels: ["other"],
    })
    expect(next).toHaveBeenCalled()
  })
  it("fails closed when the lookup fails", async () => {
    const { res, next } = await call({
      body: { promo_codes: ["X"] },
      id: "c1",
      fail: true,
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(500)
  })
})
