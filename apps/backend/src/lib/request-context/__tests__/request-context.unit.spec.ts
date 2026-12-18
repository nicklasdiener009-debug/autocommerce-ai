import { formatLog } from "../../log"
import {
  currentRequestId,
  requestIdMiddleware,
  resolveRequestId,
} from "../index"

describe("request id", () => {
  it("keeps a safe inbound id and replaces an unsafe one", () => {
    expect(resolveRequestId("abc-12345678")).toBe("abc-12345678")
    expect(resolveRequestId("bad id with spaces")).toMatch(/^[0-9a-f-]{36}$/)
    expect(resolveRequestId("short")).toMatch(/^[0-9a-f-]{36}$/)
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/)
    expect(resolveRequestId(["abc-12345678", "x"])).toBe("abc-12345678")
  })

  it("sets the response header and exposes the id to downstream code and logs", async () => {
    const headers: Record<string, string> = {}
    let seen: string | undefined
    let line = ""
    await new Promise<void>((done) =>
      requestIdMiddleware(
        { headers: { "x-request-id": "req-abcdef12" } },
        { setHeader: (k, v) => void (headers[k] = v) },
        () => {
          setTimeout(() => {
            seen = currentRequestId()
            line = formatLog("scope", "event", { a: "b" })
            done()
          }, 1)
        }
      )
    )
    expect(headers["X-Request-Id"]).toBe("req-abcdef12")
    expect(seen).toBe("req-abcdef12")
    expect(line).toBe("[scope] event a=b request_id=req-abcdef12")
  })

  it("adds no request_id outside a request and does not leak between requests", () => {
    expect(currentRequestId()).toBeUndefined()
    expect(formatLog("s", "e", {})).toBe("[s] e")
  })
})

describe("requestIdMiddleware access log field", () => {
  it("sets req.requestId to the same id as the response header", () => {
    const headers: Record<string, string> = {}
    const req: { headers: Record<string, unknown>; requestId?: string } = {
      headers: {},
    }
    requestIdMiddleware(
      req,
      {
        setHeader: (k: string, v: string) => {
          headers[k] = v
        },
      },
      () => {}
    )
    expect(req.requestId).toBeDefined()
    expect(req.requestId).toBe(headers["X-Request-Id"])
  })
})
