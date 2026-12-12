import { Modules } from "@medusajs/framework/utils"
import { GET } from "../route"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"

/**
 * GET /admin/ac/privacy-requests leaves the free text `details` out of the
 * list (IR-W2-96 L2). Fakes only; synthetic data.
 */

const listRequests = jest.fn()

function call(query: Record<string, unknown> = {}) {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  const registry: Record<string, unknown> = {
    [Modules.SALES_CHANNEL]: {
      listSalesChannels: async () => [{ id: "sc_a" }],
    },
    [PRIVACY_REQUEST_MODULE]: { listRequests },
  }
  const req = {
    query,
    get: () => "sc_a",
    scope: { resolve: (k: string) => registry[k] },
  } as never
  return GET(req, r).then(() => r)
}

describe("GET /admin/ac/privacy-requests", () => {
  it("returns rows without `details` but with the screen's fields", async () => {
    listRequests.mockResolvedValue({
      count: 1,
      requests: [
        {
          id: "preq_1",
          kind: "access",
          status: "received",
          identity_state: "pending",
          due_at: "2026-12-30T00:00:00Z",
          details: "synthetic free text with personal data",
        },
      ],
    })
    const r = await call()
    expect(r.statusCode).toBe(200)
    expect(r.body.count).toBe(1)
    expect(r.body.requests).toEqual([
      {
        id: "preq_1",
        kind: "access",
        status: "received",
        identity_state: "pending",
        due_at: "2026-12-30T00:00:00Z",
      },
    ])
    expect(JSON.stringify(r.body)).not.toContain("personal data")
  })
})
