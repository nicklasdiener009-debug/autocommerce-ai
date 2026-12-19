import { GET } from "../route"
import { CATALOGUE_IMPORT_MODULE } from "../../../../../modules/catalogue-import"

/** GET /store/ac/product-redirect with the redirect store and query faked; synthetic data only. */

let rows: { product_id: string }[]
let product: any
const list = jest.fn()

const mkRes = () => {
  const r: any = { code: 0, body: undefined, headers: {} }
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => ((r.headers[k] = v), r)
  return r
}

const call = async (handle: unknown, channels: unknown = ["sc_a"]) => {
  const res = mkRes()
  await GET(
    {
      query: { handle },
      publishable_key_context: { sales_channel_ids: channels },
      scope: {
        resolve: (key: string) =>
          key === CATALOGUE_IMPORT_MODULE
            ? { listProductHandleRedirects: list }
            : { graph: async () => ({ data: product ? [product] : [] }) },
      },
    } as any,
    res
  )
  return res
}

const NOT_FOUND = { code: "not_found", message: "no such product" }

beforeEach(() => {
  rows = [{ product_id: "prod_1" }]
  product = {
    handle: "new-handle",
    status: "published",
    sales_channels: [{ id: "sc_a" }],
  }
  list.mockReset().mockImplementation(async () => rows)
})

describe("GET /store/ac/product-redirect", () => {
  it("returns the current handle with a short public cache", async () => {
    const r = await call("old-handle")
    expect([r.code, r.body]).toEqual([200, { handle: "new-handle" }])
    expect(r.headers["Cache-Control"]).toBe("public, max-age=900")
    expect(r.headers.Vary).toBe("x-publishable-api-key")
    expect(list).toHaveBeenCalledWith(
      { old_handle: "old-handle", serve: true },
      { select: ["product_id"], take: 1 }
    )
  })

  it.each([
    ["no key channel", "old-handle", []],
    ["two key channels", "old-handle", ["a", "b"]],
    ["non-string handle", ["old-handle"], ["sc_a"]],
    ["handle over 100 characters", "a".repeat(101), ["sc_a"]],
    ["handle with a bad character", "Old_Handle", ["sc_a"]],
  ])("404 without a lookup: %s", async (_n, handle, channels) => {
    const r = await call(handle, channels)
    expect([r.code, r.body]).toEqual([404, NOT_FOUND])
    expect(list).not.toHaveBeenCalled()
  })

  it("404 when no served redirect exists", async () => {
    rows = []
    expect((await call("old-handle")).code).toBe(404)
  })

  it("404 when the product is gone, unpublished, unchanged or in another channel", async () => {
    product = null
    expect((await call("old-handle")).code).toBe(404)
    product = { handle: "n", status: "draft", sales_channels: [{ id: "sc_a" }] }
    expect((await call("old-handle")).code).toBe(404)
    product = {
      handle: "old-handle",
      status: "published",
      sales_channels: [{ id: "sc_a" }],
    }
    expect((await call("old-handle")).code).toBe(404)
    product = {
      handle: "n",
      status: "published",
      sales_channels: [{ id: "x" }],
    }
    expect((await call("old-handle")).code).toBe(404)
    product = { handle: "n", status: "published" }
    expect((await call("old-handle")).code).toBe(404)
  })
})
