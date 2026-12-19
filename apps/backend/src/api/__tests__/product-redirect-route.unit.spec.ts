import { GET, PRODUCT_REDIRECT_PATH } from "../store/ac/product-redirect/route"

/** B127-07 / IR-W2-122 M1: old product handle -> current handle, 404 otherwise. */

type Product = {
  handle: string
  status: string
  sales_channels?: ({ id: string } | null)[] | null
}

function call(opts: {
  handle?: unknown
  channels?: unknown
  rows?: { product_id: string }[]
  product?: Product | null
}) {
  const list = jest.fn(async () => opts.rows ?? [{ product_id: "prod_1" }])
  const graph = jest.fn(async () => ({
    data: opts.product === null ? [] : [opts.product],
  }))
  const headers: Record<string, string> = {}
  const res: any = {
    statusCode: 0,
    body: undefined,
    setHeader: (k: string, v: string) => (headers[k] = v),
    status(c: number) {
      this.statusCode = c
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
  }
  const req: any = {
    query: "handle" in opts ? { handle: opts.handle } : {},
    publishable_key_context:
      opts.channels === undefined
        ? { sales_channel_ids: ["sc_A"] }
        : { sales_channel_ids: opts.channels },
    scope: {
      resolve: (k: string) =>
        k === "query" ? { graph } : { listProductHandleRedirects: list },
    },
  }
  return GET(req, res).then(() => ({ res, headers, list, graph }))
}

const live: Product = {
  handle: "new-mug",
  status: "published",
  sales_channels: [{ id: "sc_A" }],
}

describe("store product redirect (B127-07)", () => {
  it("has its path", () => {
    expect(PRODUCT_REDIRECT_PATH).toBe("/store/ac/product-redirect")
  })

  it("answers the current handle, cacheable per publishable key", async () => {
    const { res, headers, list } = await call({
      handle: "imp-old-1",
      product: live,
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ handle: "new-mug" })
    expect(headers["Cache-Control"]).toBe("public, max-age=900")
    expect(headers.Vary).toBe("x-publishable-api-key")
    expect(list).toHaveBeenCalledWith(
      { old_handle: "imp-old-1", serve: true },
      { select: ["product_id"], take: 1 }
    )
  })

  it.each([
    ["no handle", {}],
    ["a non-string handle", { handle: ["a"] }],
    ["an over-long handle", { handle: "a".repeat(101) }],
    ["an invalid handle", { handle: "Bad Handle" }],
    ["no single channel", { handle: "old", channels: ["a", "b"] }],
  ])("is 404 without a lookup for %s", async (_, o) => {
    const { res, list } = await call(o as never)
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ code: "not_found", message: "no such product" })
    expect(list).not.toHaveBeenCalled()
  })

  it.each([
    ["no opted-in redirect", { rows: [] }],
    ["a missing product", { product: null }],
    ["an unpublished product", { product: { ...live, status: "draft" } }],
    ["a handle that did not change", { product: { ...live, handle: "old" } }],
    [
      "a product of another channel",
      { product: { ...live, sales_channels: [null, { id: "sc_B" }] } },
    ],
    [
      "a product without channels",
      { product: { ...live, sales_channels: null } },
    ],
  ])("is 404 for %s", async (_, o) => {
    const { res } = await call({ handle: "old", product: live, ...o } as never)
    expect(res.statusCode).toBe(404)
    expect(res.body.code).toBe("not_found")
  })
})
