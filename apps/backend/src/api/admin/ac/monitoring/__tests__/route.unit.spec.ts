import { StoreLaunchError } from "../../../../../modules/store-launch/errors"

const listStores = jest.fn()
jest.mock("../../../../../lib/monitoring/medusa", () => ({
  containerMonitoringPorts: () => ({ now: () => new Date(), listStores }),
}))

import { GET } from "../route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

describe("GET /admin/ac/monitoring error mapping (C-09)", () => {
  it("answers a module error with its status and coded JSON", async () => {
    listStores.mockRejectedValueOnce(
      new StoreLaunchError("store_misconfigured", 409, "broken store")
    )
    const r = res()
    await GET({ query: {}, scope: {} } as any, r)
    expect([r.statusCode, r.body]).toEqual([
      409,
      { code: "store_misconfigured", message: "broken store" },
    ])
  })

  it("lets an unknown error through to Medusa's 500", async () => {
    listStores.mockRejectedValueOnce(new Error("boom"))
    await expect(GET({ query: {}, scope: {} } as any, res())).rejects.toThrow(
      "boom"
    )
  })
})
