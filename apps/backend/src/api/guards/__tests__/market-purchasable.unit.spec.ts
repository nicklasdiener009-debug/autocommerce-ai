import { refuseUnpurchasableMarket } from "../market-purchasable"

function run(opts: {
  body?: any
  id?: string
  region?: string[]
  cart?: { region: string[]; ship?: string } | null
  fail?: boolean
}) {
  const scope = {
    resolve: () => ({
      graph: async (c: any) => {
        if (opts.fail) throw new Error("db")
        if (c.entity === "region")
          return {
            data: [
              {
                id: "r",
                countries: (opts.region ?? []).map((iso_2) => ({ iso_2 })),
              },
            ],
          }
        return {
          data: opts.cart
            ? [
                {
                  id: opts.id,
                  region: {
                    countries: opts.cart.region.map((iso_2) => ({ iso_2 })),
                  },
                  shipping_address: opts.cart.ship
                    ? { country_code: opts.cart.ship }
                    : null,
                },
              ]
            : [],
        }
      },
    }),
  }
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  return refuseUnpurchasableMarket(
    { scope, body: opts.body, params: opts.id ? { id: opts.id } : {} } as any,
    res,
    next
  ).then(() => ({ res, next }))
}

describe("refuseUnpurchasableMarket (B172-06)", () => {
  it.each(["nl", "de", "NL"])("lets enabled %s through", async (c) => {
    const { next, res } = await run({
      body: { shipping_address: { country_code: c } },
    })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })
  it("refuses FR in the body with 422 market_not_purchasable", async () => {
    const { next, res } = await run({
      body: { shipping_address: { country_code: "fr" } },
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(422)
    expect(res.json.mock.calls[0][0].code).toBe("market_not_purchasable")
  })
  it("refuses a cart created in an FR region", async () => {
    const { next, res } = await run({
      body: { region_id: "r" },
      region: ["fr"],
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(422)
  })
  it("lets a cart in an NL region through", async () => {
    const { next } = await run({ body: { region_id: "r" }, region: ["nl"] })
    expect(next).toHaveBeenCalled()
  })
  it("refuses a line add on a stored FR cart", async () => {
    const { next, res } = await run({
      id: "c1",
      body: {},
      cart: { region: ["fr"] },
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(422)
  })
  it("refuses a stored cart whose address is FR even in an NL region", async () => {
    const { next } = await run({
      id: "c1",
      body: {},
      cart: { region: ["nl"], ship: "fr" },
    })
    expect(next).not.toHaveBeenCalled()
  })
  it("lets a stored NL and DE cart through", async () => {
    expect(
      (await run({ id: "c1", body: {}, cart: { region: ["nl"], ship: "nl" } }))
        .next
    ).toHaveBeenCalled()
    expect(
      (await run({ id: "c1", body: {}, cart: { region: ["de"], ship: "de" } }))
        .next
    ).toHaveBeenCalled()
  })
  it("fails closed when the lookup fails", async () => {
    const { next, res } = await run({ id: "c1", body: {}, fail: true })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(500)
  })
})
