import { ConnectorError } from "../../contract"
import { PipelineNotWiredError } from "../ports"
import {
  sendError,
  syncErrorStatus,
} from "../../../../api/admin/ac/suppliers/shared"

/** Admin error mapping (security re-review of #48). */
function capture(e: unknown) {
  const out: { status?: number; body?: any } = {}
  const res: any = {
    status(s: number) {
      out.status = s
      return res
    },
    json(b: unknown) {
      out.body = b
      return res
    },
  }
  sendError(res, e)
  return out
}

class SyncError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = "SyncError"
  }
}

describe("sendError", () => {
  it("maps the sync layer's SyncError codes to 4xx", () => {
    expect(capture(new SyncError("alert_not_found", "x"))).toEqual({
      status: 404,
      body: { code: "alert_not_found", message: "alert not found" },
    })
    expect(capture(new SyncError("alert_not_open", "x")).status).toBe(409)
    expect(capture(new SyncError("cost_changed", "x")).status).toBe(409)
    expect(capture(new SyncError("invalid_actor", "x")).status).toBe(400)
    expect([
      syncErrorStatus("supplier_not_found"),
      syncErrorStatus("invalid_x"),
      syncErrorStatus("empty_feed"),
    ]).toEqual([404, 400, 409])
  })

  it("never surfaces a supplier's 401/403 as our own status", () => {
    for (const status of [401, 403]) {
      const r = capture(
        new ConnectorError("auth_failed", "upstream said no", { status })
      )
      expect(r).toEqual({
        status: 502,
        body: { code: "supplier_upstream_error", message: "auth_failed" },
      })
    }
  })

  it("ignores a 4xx status carried by any other error", () => {
    const e = Object.assign(new Error("boom"), {
      status: 403,
      code: "forbidden",
    })
    // Not answered here: it reaches Medusa's error handler as a 500.
    expect(() => capture(e)).toThrow(e)
  })

  it("answers 503 while the pipeline is not wired", () => {
    expect(capture(new PipelineNotWiredError("connector_context"))).toEqual({
      status: 503,
      body: {
        code: "pipeline_not_wired",
        message: "the supplier pipeline is not available yet",
      },
    })
  })
})
