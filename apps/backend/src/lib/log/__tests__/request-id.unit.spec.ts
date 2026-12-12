import { formatLog } from ".."
import {
  currentRequestId,
  runWithRequestId,
  sanitizeRequestId,
} from "../request-context"
import { requestIdMiddleware } from "../../../api/request-id"

describe("request id (AG-015-21)", () => {
  it("leaves lines unchanged outside a request", () => {
    expect(formatLog("s", "e", { a: "b" })).toBe("[s] e a=b")
  })

  it("adds request_id inside a request, also after an await", async () => {
    await runWithRequestId("req-12345678", async () => {
      await Promise.resolve()
      expect(formatLog("s", "e", { a: "b" })).toBe(
        "[s] e a=b request_id=req-12345678"
      )
    })
    expect(currentRequestId()).toBeUndefined()
  })

  it("keeps an explicit request_id field", () => {
    runWithRequestId("req-12345678", () => {
      expect(formatLog("s", "e", { request_id: "mine" })).toBe(
        "[s] e request_id=mine"
      )
    })
  })

  it("accepts a plain client id and replaces unsafe ones", () => {
    expect(sanitizeRequestId("abc-12345678_X")).toBe("abc-12345678_X")
    for (const bad of ["short", "x".repeat(65), "a b c d e f g h", "id\nforged=1", undefined, 5]) {
      const id = sanitizeRequestId(bad)
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
    }
  })

  it("middleware sets req.requestId, the response header and the context", () => {
    const req: any = { headers: { "x-request-id": "client-id-1234" } }
    const headers: Record<string, string> = {}
    const res: any = { setHeader: (k: string, v: string) => (headers[k] = v) }
    let seen: string | undefined
    requestIdMiddleware(req, res, () => {
      seen = currentRequestId()
    })
    expect([req.requestId, headers["x-request-id"], seen]).toEqual([
      "client-id-1234",
      "client-id-1234",
      "client-id-1234",
    ])
  })
})
