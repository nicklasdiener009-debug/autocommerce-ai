import { checkLimit, createLimiter } from "../../lib/rate-limit"
import { closeRateLimitRedis } from "../../lib/rate-limit/redis"
import { closedPort, startSilentTcp } from "./fault-server"

/**
 * AG-015-18: the REAL ioredis client against a dead (refused) and a hung
 * (accepts, never answers) Redis. The limiter must turn both into its fail
 * mode within about two seconds, never hang the request, and never leak the
 * identifier into logs.
 */
const OLD = process.env.REDIS_URL
afterEach(async () => {
  await closeRateLimitRedis()
  if (OLD === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = OLD
})

const logger = () => {
  const lines: string[] = []
  return { lines, warn: (m: string) => void lines.push(m) }
}
const limiter = (failMode: "open" | "closed") =>
  createLimiter({ name: "fault", limit: 5, windowSeconds: 60, failMode })

describe.each([
  ["refused", async () => ({ port: await closedPort(), stop: async () => {} })],
  ["hung", async () => startSilentTcp()],
])("Redis %s", (_name, make) => {
  it("fail-open allows, marks the decision degraded and warns without the identifier", async () => {
    const r = await make()
    process.env.REDIS_URL = `redis://127.0.0.1:${r.port}`
    const log = logger()
    const t = Date.now()
    const d = await checkLimit(limiter("open"), "203.0.113.7", log)
    expect(d).toEqual({ allowed: true, degraded: true })
    expect(Date.now() - t).toBeLessThan(4_000)
    expect(log.lines.join("\n")).toContain("rate_limit.unavailable")
    expect(log.lines.join("\n")).not.toContain("203.0.113.7")
    await r.stop()
  }, 15_000)

  it("fail-closed refuses with a Retry-After of the window", async () => {
    const r = await make()
    process.env.REDIS_URL = `redis://127.0.0.1:${r.port}`
    const t = Date.now()
    const d = await checkLimit(limiter("closed"), "203.0.113.7", logger())
    expect(d).toEqual({ allowed: false, retryAfterSeconds: 60 })
    expect(Date.now() - t).toBeLessThan(4_000)
    await r.stop()
  }, 15_000)
})

it("a Redis that answers garbage is a store failure, not a free pass or a crash", async () => {
  const net = await import("node:net")
  const server = net.createServer((s) => {
    s.on("error", () => undefined)
    s.on("data", () => s.write("+OK\r\n"))
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  process.env.REDIS_URL = `redis://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`
  const d = await checkLimit(limiter("closed"), "x", logger())
  expect(d.allowed).toBe(false)
  await closeRateLimitRedis()
  await new Promise<void>((r) => server.close(() => r()))
}, 15_000)
