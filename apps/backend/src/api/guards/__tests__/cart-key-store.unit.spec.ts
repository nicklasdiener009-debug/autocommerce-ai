import {
  hideCompletedCart,
  hideForeignCartRef,
  keyAllowsChannel,
} from "../store-hardening"

/** B184-01: a cart is read or changed only with a key of its own store. */

let cart: Record<string, unknown> | undefined
const scope = {
  resolve: () => ({ graph: async () => ({ data: cart ? [cart] : [] }) }),
}
const res = () => {
  const r: any = { code: 0 }
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown>, channels: unknown = ["sc_a"]) =>
  ({
    scope,
    params: {},
    query: {},
    body: {},
    publishable_key_context: { sales_channel_ids: channels },
    ...over,
  }) as any

async function run(fn: typeof hideCompletedCart, r: any) {
  const out = res()
  const next = jest.fn()
  await fn(r, out, next)
  return {
    code: out.code,
    next: next.mock.calls.length,
    arg: next.mock.calls[0]?.[0],
  }
}

beforeEach(() => {
  cart = { id: "cart_1", completed_at: null, sales_channel_id: "sc_a" }
})

describe("keyAllowsChannel", () => {
  it.each([
    [["sc_a"], "sc_a", true],
    [["sc_a", "sc_b"], "sc_b", true],
    [["sc_b"], "sc_a", false],
    [[], "sc_a", false],
    [undefined, "sc_a", false],
    [["sc_a"], null, false],
    [["sc_a"], "", false],
  ])("key %j, channel %j -> %s", (ids, channel, want) => {
    expect(
      keyAllowsChannel(
        { publishable_key_context: { sales_channel_ids: ids } },
        channel
      )
    ).toBe(want)
  })
})

describe("hideCompletedCart (path id)", () => {
  it("own store's open cart passes; another store's key, no key channels or a completed cart get 404", async () => {
    const p = { params: { id: "cart_1" } }
    expect(await run(hideCompletedCart, req(p))).toEqual({
      code: 0,
      next: 1,
      arg: undefined,
    })
    expect((await run(hideCompletedCart, req(p, ["sc_b"]))).code).toBe(404)
    expect((await run(hideCompletedCart, req(p, []))).code).toBe(404)
    expect((await run(hideCompletedCart, req(p, null))).code).toBe(404)
    cart = { ...cart, completed_at: new Date() }
    expect((await run(hideCompletedCart, req(p))).code).toBe(404)
  })

  it("an unknown cart goes on to Medusa's own 404", async () => {
    cart = undefined
    expect(
      await run(hideCompletedCart, req({ params: { id: "cart_x" } }, ["sc_b"]))
    ).toEqual({
      code: 0,
      next: 1,
      arg: undefined,
    })
  })

  it("a lookup error goes to the error handler (fail closed)", async () => {
    const boom = new Error("db down")
    const r = req({ params: { id: "cart_1" } })
    r.scope = { resolve: () => ({ graph: async () => Promise.reject(boom) }) }
    expect(await run(hideCompletedCart, r)).toEqual({
      code: 0,
      next: 1,
      arg: boom,
    })
  })
})

describe("hideForeignCartRef (query or body cart_id)", () => {
  it("checks cart_id in the query and in the body", async () => {
    expect(
      (
        await run(
          hideForeignCartRef,
          req({ query: { cart_id: "cart_1" } }, ["sc_b"])
        )
      ).code
    ).toBe(404)
    expect(
      (
        await run(
          hideForeignCartRef,
          req({ body: { cart_id: "cart_1" } }, ["sc_b"])
        )
      ).code
    ).toBe(404)
    expect(
      (await run(hideForeignCartRef, req({ query: { cart_id: "cart_1" } })))
        .next
    ).toBe(1)
    expect((await run(hideForeignCartRef, req({}, ["sc_b"]))).next).toBe(1)
  })
})
