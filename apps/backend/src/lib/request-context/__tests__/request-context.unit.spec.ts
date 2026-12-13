import { formatLog } from "../../log"
import {
  currentRequestId,
  requestIdMiddleware,
  resolveRequestId,
  runWithRequestId,
  withErrorRequestId,
} from "../index"
import { withRequestEvidence } from "../../../modules/ops-exception/service"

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

describe("B138-04 request id in error bodies and owner exceptions", () => {
  it("adds request_id to a JSON error body only", () => {
    expect(
      withErrorRequestId(409, { code: "x", message: "m" }, "rid-12345678")
    ).toEqual({
      code: "x",
      message: "m",
      request_id: "rid-12345678",
    })
    expect(withErrorRequestId(200, { ok: true }, "rid-12345678")).toEqual({
      ok: true,
    })
    expect(
      withErrorRequestId(undefined, { code: "x" }, "rid-12345678")
    ).toEqual({ code: "x" })
    expect(withErrorRequestId(500, [1], "rid-12345678")).toEqual([1])
    expect(withErrorRequestId(500, "text", "rid-12345678")).toBe("text")
    expect(
      withErrorRequestId(400, { code: "x", request_id: "kept" }, "rid-12345678")
    ).toEqual({ code: "x", request_id: "kept" })
  })

  it("the middleware wraps res.json: error responses carry the header's id", () => {
    const headers: Record<string, string> = {}
    const sent: unknown[] = []
    const res = {
      statusCode: 200,
      setHeader: (k: string, v: string) => void (headers[k] = v),
      json(body: unknown) {
        sent.push(body)
        return this
      },
    }
    requestIdMiddleware(
      { headers: { "x-request-id": "req-abcdef12" } },
      res,
      () => {}
    )
    res.json({ items: [] })
    res.statusCode = 429
    res.json({ code: "rate_limited", message: "slow down" })
    expect(sent).toEqual([
      { items: [] },
      {
        code: "rate_limited",
        message: "slow down",
        request_id: "req-abcdef12",
      },
    ])
    expect(headers["X-Request-Id"]).toBe("req-abcdef12")
  })

  it("an owner exception opened during a request records the request id", () => {
    const input = {
      kind: "risk_review",
      evidence: { reason: "x" },
    } as any
    expect(withRequestEvidence(input)).toBe(input)
    const inside = runWithRequestId("req-abcdef12", () =>
      withRequestEvidence(input)
    )
    expect(inside.evidence).toEqual({ reason: "x", request_id: "req-abcdef12" })
    expect(input.evidence).toEqual({ reason: "x" })
    const kept = runWithRequestId("req-abcdef12", () =>
      withRequestEvidence({ ...input, evidence: { request_id: "orig" } })
    )
    expect(kept.evidence).toEqual({ request_id: "orig" })
  })
})
