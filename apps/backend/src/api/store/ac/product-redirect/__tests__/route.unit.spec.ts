import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { CATALOGUE_IMPORT_MODULE } from "../../../../../modules/catalogue-import"
import { GET, PRODUCT_REDIRECT_PATH } from "../route"

/**
 * B156-09: old-handle redirects (B127-07, IR-W2-122 M1). Off unless the
 * store opted in (`serve: true` filter), only for a published product of the
 * key's own channel; everything else is the same 404.
 */
const CH = "sc_1"
let redirects: { product_id: string }[]
let product: Record<string, unknown> | undefined
const list = jest.fn(async () => redirects)
const scope = {
  resolve: (k: string) =>
    k === CATALOGUE_IMPORT_MODULE
      ? { listProductHandleRedirects: list }
      : k === ContainerRegistrationKeys.QUERY
        ? { graph: async () => ({ data: product ? [product] : [] }) }
        : undefined,
}
const req = (handle: unknown, channels: unknown = [CH]) =>
  ({
    query: { handle },
    scope,
    publishable_key_context: { sales_channel_ids: channels },
  }) as any
const res = () => {
  const r: any = { headers: {} as Record<string, string> }
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const run = async (handle: unknown, channels?: unknown) => {
  const r = res()
  await GET(req(handle, channels), r)
  return r
}

beforeEach(() => {
  list.mockClear()
  redirects = [{ product_id: "prod_1" }]
  product = {
    handle: "new-lamp",
    status: "published",
    sales_channels: [{ id: CH }],
  }
})

describe("GET /store/ac/product-redirect", () => {
  it("has a stable path", () => {
    expect(PRODUCT_REDIRECT_PATH).toBe("/store/ac/product-redirect")
  })

  it("answers the current handle for an opted-in redirect, cacheable per key", async () => {
    const r = await run("old-lamp")
    expect(r.code).toBe(200)
    expect(r.body).toEqual({ handle: "new-lamp" })
    expect(r.headers["Cache-Control"]).toBe("public, max-age=900")
    expect(r.headers.Vary).toBe("x-publishable-api-key")
    expect(list).toHaveBeenCalledWith(
      { old_handle: "old-lamp", serve: true },
      { select: ["product_id"], take: 1 }
    )
  })

  it("off by default: a redirect the store did not opt in to is not found", async () => {
    redirects = [] // the serve: true filter finds nothing
    const r = await run("old-lamp")
    expect(r.code).toBe(404)
    expect(r.body).toEqual({ code: "not_found", message: "no such product" })
  })

  it.each([
    ["no key channel", "old-lamp", []],
    ["two key channels", "old-lamp", [CH, "sc_2"]],
    ["a non-string handle", ["a"], [CH]],
    ["a malformed handle", "Old_Lamp", [CH]],
    ["a too long handle", "a".repeat(101), [CH]],
  ])("refuses %s before any read", async (_n, handle, channels) => {
    expect((await run(handle, channels)).code).toBe(404)
    expect(list).not.toHaveBeenCalled()
  })

  it.each([
    ["missing", undefined],
    [
      "unpublished",
      { handle: "new-lamp", status: "draft", sales_channels: [{ id: CH }] },
    ],
    [
      "unchanged handle",
      { handle: "old-lamp", status: "published", sales_channels: [{ id: CH }] },
    ],
    [
      "in another channel",
      {
        handle: "new-lamp",
        status: "published",
        sales_channels: [{ id: "sc_2" }],
      },
    ],
    ["without channels", { handle: "new-lamp", status: "published" }],
  ])("a %s product is not found", async (_n, p) => {
    product = p as never
    expect((await run("old-lamp")).code).toBe(404)
  })
})
