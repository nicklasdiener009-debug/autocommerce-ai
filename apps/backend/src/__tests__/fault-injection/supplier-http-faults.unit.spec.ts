import { ConnectorError } from "../../lib/supplier/contract"
import { createSafeHttpClient } from "../../lib/supplier/http"
import { FaultHttpServer } from "./fault-server"

/**
 * AG-015-18: the supplier safe HTTP client against socket-level faults the
 * existing suite does not script: resets, truncated bodies, junk status
 * lines, flapping 5xx followed by recovery, duplicate pages.
 * Fail-safe: every fault is a typed ConnectorError (so a run is recorded as
 * failed, nothing half-applied), retries are bounded, and a recovered
 * supplier is read again without side effects.
 */
const ENV = { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" }
const server = new FaultHttpServer()
const sleeps: number[] = []
const client = () =>
  createSafeHttpClient({
    supplierId: `f-${Math.random()}`,
    rateLimit: { requests_per_minute: 600, max_concurrent: 4 },
    env: ENV,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0.5,
  })
const get = (path = "/v1/products", timeout_ms = 1_000) =>
  client().get({ url: `${server.url}${path}`, timeout_ms }, "api")
const code = async (p: Promise<unknown>) => {
  try {
    await p
    return "ok"
  } catch (e) {
    if (e instanceof ConnectorError) return e.code
    throw e
  }
}

beforeAll(() => server.start())
afterAll(() => server.stop())
beforeEach(() => {
  sleeps.length = 0
})

describe("supplier HTTP faults", () => {
  it("a connection reset is unavailable after bounded retries", async () => {
    server.script([], { kind: "reset" })
    expect(await code(get())).toBe("unavailable")
    expect(server.seen.length).toBeLessThanOrEqual(4)
    expect(sleeps.length).toBeLessThanOrEqual(3)
  })

  it("a body cut off mid-answer is never returned as data", async () => {
    server.script([], { kind: "truncate", body: '{"data":[{"id":"1"' })
    const c = await code(get())
    expect(["unavailable", "invalid_response", "timeout"]).toContain(c)
  })

  it("flapping: 503, reset, then healthy: succeeds with backoff between tries", async () => {
    server.script(
      [{ kind: "json", status: 503, body: {} }, { kind: "reset" }],
      { kind: "json", body: { data: [{ id: "1" }] } }
    )
    const res = await get()
    expect(res.status).toBe(200)
    expect(sleeps).toHaveLength(2)
    expect(sleeps[1]).toBeGreaterThanOrEqual(sleeps[0])
  })

  it("a hung supplier times out within the per-request limit, not the retry budget times infinity", async () => {
    server.script([], { kind: "hang" })
    const t = Date.now()
    expect(await code(get("/v1/products", 150))).toBe("timeout")
    expect(Date.now() - t).toBeLessThan(5_000)
  })

  it("a slow-then-fast supplier recovers on the retry", async () => {
    server.script([{ kind: "hang" }], { kind: "json", body: { data: [] } })
    const res = await get("/v1/products", 150)
    expect(res.status).toBe(200)
  })

  it.each([
    ["404", 404],
    ["410", 410],
    ["418", 418],
  ])("%s is invalid_response and is not retried", async (_n, status) => {
    server.script([], { kind: "json", status, body: {} })
    expect(await code(get())).toBe("invalid_response")
    expect(server.seen).toHaveLength(1)
  })

  it("duplicate identical answers are returned identically (the caller dedupes by key)", async () => {
    server.script([], { kind: "json", body: { data: [{ id: "1" }] } })
    const a = await get()
    const b = await get()
    expect(a.body).toBe(b.body)
  })

  it("error messages never echo the body the supplier sent", async () => {
    server.script([], {
      kind: "raw",
      status: 500,
      body: "SECRET-TOKEN-abc leaked-by-supplier",
    })
    const e = await get().catch((x) => x)
    expect(String(e.message)).not.toContain("SECRET-TOKEN")
  })
})
