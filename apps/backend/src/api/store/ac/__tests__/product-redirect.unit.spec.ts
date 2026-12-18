import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { CATALOGUE_IMPORT_MODULE } from "../../../../modules/catalogue-import"
import { GET, PRODUCT_REDIRECT_PATH } from "../product-redirect/route"

const published = {
  status: "published",
  handle: "new-item",
  sales_channels: [{ id: "store-a" }],
}

function setup() {
  const listProductHandleRedirects = jest
    .fn()
    .mockResolvedValue([{ product_id: "prod_1" }])
  const graph = jest.fn().mockResolvedValue({ data: [published] })
  const resolve = jest.fn((key: string) => {
    if (key === CATALOGUE_IMPORT_MODULE) return { listProductHandleRedirects }
    if (key === ContainerRegistrationKeys.QUERY) return { graph }
    return undefined
  })
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    setHeader: jest.fn(),
  }
  async function request(handle: unknown, ids: unknown = ["store-a"]) {
    await GET(
      {
        query: { handle },
        scope: { resolve },
        publishable_key_context:
          ids === null ? undefined : { sales_channel_ids: ids },
      } as never,
      res as never
    )
  }
  function expectHidden() {
    expect(res.status.mock.calls).toEqual([[404]])
    expect(res.json.mock.calls).toEqual([
      [{ code: "not_found", message: "no such product" }],
    ])
    expect(res.setHeader).not.toHaveBeenCalled()
  }
  return {
    request,
    expectHidden,
    resolve,
    listProductHandleRedirects,
    graph,
    res,
  }
}

describe("GET store product redirect", () => {
  it.each(
    [null, [], ["store-a", "store-b"], [123], [""]].map((ids) => ({ ids }))
  )(
    "rejects ambiguous or absent store context $ids before lookup",
    async ({ ids }) => {
      const f = setup()
      await f.request("old-item", ids)
      f.expectHidden()
      expect(f.resolve).not.toHaveBeenCalled()
    }
  )
  it.each(
    [
      undefined,
      ["old-item"],
      "",
      "a".repeat(101),
      "Upper",
      "a--b",
      "-a",
      "a-",
      "a/b",
      "a b",
    ].map((handle) => ({ handle }))
  )("rejects invalid handle $handle before lookup", async ({ handle }) => {
    const f = setup()
    await f.request(handle)
    f.expectHidden()
    expect(f.resolve).not.toHaveBeenCalled()
  })
  it("looks up opted-in redirects only and skips product reads without a match", async () => {
    const f = setup()
    f.listProductHandleRedirects.mockResolvedValue([])
    await f.request("old-item")
    expect(f.listProductHandleRedirects).toHaveBeenCalledWith(
      { old_handle: "old-item", serve: true },
      { select: ["product_id"], take: 1 }
    )
    expect(f.graph).not.toHaveBeenCalled()
    f.expectHidden()
  })
  it.each([
    { name: "deleted", data: [] },
    { name: "draft", data: [{ ...published, status: "draft" }] },
    { name: "unchanged", data: [{ ...published, handle: "old-item" }] },
    {
      name: "foreign",
      data: [{ ...published, sales_channels: [{ id: "store-b" }] }],
    },
    {
      name: "no channel relation",
      data: [{ ...published, sales_channels: null }],
    },
    { name: "empty channels", data: [{ ...published, sales_channels: [] }] },
  ])("hides $name products like unknown handles", async ({ data }) => {
    const f = setup()
    f.graph.mockResolvedValue({ data })
    await f.request("old-item")
    f.expectHidden()
  })
  it.each(["1", "old-item-37", "a".repeat(100)])(
    "returns only the new handle and varies cache by publishable key for %s",
    async (handle) => {
      const f = setup()
      expect(PRODUCT_REDIRECT_PATH).toBe("/store/ac/product-redirect")
      f.graph.mockResolvedValue({
        data: [
          {
            ...published,
            sales_channels: [null, { id: "store-b" }, { id: "store-a" }],
          },
        ],
      })
      await f.request(handle)
      expect(f.graph).toHaveBeenCalledWith({
        entity: "product",
        filters: { id: "prod_1" },
        fields: ["handle", "status", "sales_channels.id"],
      })
      expect(f.res.status.mock.calls).toEqual([[200]])
      expect(f.res.json.mock.calls).toEqual([[{ handle: "new-item" }]])
      expect(f.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "public, max-age=900"
      )
      expect(f.res.setHeader).toHaveBeenCalledWith(
        "Vary",
        "x-publishable-api-key"
      )
    }
  )
})
