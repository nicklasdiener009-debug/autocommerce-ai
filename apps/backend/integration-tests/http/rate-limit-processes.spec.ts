import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import path from "node:path"
import Redis from "ioredis"

/**
 * R-024: two separate Node processes (each its own Redis connection and
 * limiter, like two backend instances) share one Redis. Together they may
 * pass exactly `limit` hits; the rest get 429 with Retry-After.
 */

const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379"
const CHILD = path.join(__dirname, "../fixtures/rate-limit-child.ts")
// Counter keys are a keyed hash (AG-015-05). Without LOG_HASH_SECRET each
// process uses its own random key, so the processes share one key here, as
// production instances must (assertLogHashSecret).
const SHARED_HASH_KEY = randomBytes(16).toString("hex")
jest.setTimeout(60_000)

type ChildResult = {
  pid: number
  allowed: number
  refused: number
  retryAfter: number
}

function startChild(prefix: string, limit: number, hits: number) {
  const child = spawn(
    process.execPath,
    [
      "-r",
      "ts-node/register/transpile-only",
      CHILD,
      REDIS_URL,
      prefix,
      String(limit),
      String(hits),
    ],
    {
      cwd: path.join(__dirname, "../.."),
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: "true",
        LOG_HASH_SECRET: SHARED_HASH_KEY,
      },
      stdio: ["pipe", "pipe", "pipe"],
    }
  )
  let out = ""
  let err = ""
  child.stdout.on("data", (d) => (out += d))
  child.stderr.on("data", (d) => (err += d))
  const ready = new Promise<void>((resolve, reject) => {
    const check = () => (out.includes("ready\n") ? resolve() : undefined)
    child.stdout.on("data", check)
    child.on("exit", (code) =>
      reject(new Error(`child exited ${code}: ${err}`))
    )
  })
  const done = new Promise<ChildResult>((resolve, reject) => {
    child.on("exit", (code) => {
      if (code !== 0) {
        return reject(new Error(`child exited ${code}: ${err}`))
      }
      const line = out.split("\n").find((l) => l.startsWith("{"))
      resolve(JSON.parse(line!))
    })
  })
  return { child, ready, done }
}

describe("shared rate limit across two backend processes (R-024)", () => {
  const prefix = `ac:rl:test:${randomBytes(6).toString("hex")}`
  const redis = new Redis(REDIS_URL)

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}:*`)
    if (keys.length) {
      await redis.del(...keys)
    }
    await redis.quit()
  })

  it("allows exactly `limit` hits in total; every counter has a TTL", async () => {
    const limit = 25
    const a = startChild(prefix, limit, 20)
    const b = startChild(prefix, limit, 20)
    await Promise.all([a.ready, b.ready])
    a.child.stdin.end("go\n")
    b.child.stdin.end("go\n")
    const [ra, rb] = await Promise.all([a.done, b.done])

    expect(ra.pid).not.toBe(rb.pid)
    expect(ra.allowed + rb.allowed).toBe(limit)
    expect(ra.refused + rb.refused).toBe(40 - limit)
    expect(ra.allowed).toBeGreaterThan(0)
    expect(rb.allowed).toBeGreaterThan(0)
    expect(Math.max(ra.retryAfter, rb.retryAfter)).toBeLessThanOrEqual(60)

    const keys = await redis.keys(`${prefix}:*`)
    expect(keys).toHaveLength(1)
    expect(keys[0]).not.toContain("cart_shared")
    expect(Number(await redis.get(keys[0]))).toBe(40)
    const ttl = await redis.pttl(keys[0])
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(60_000)
  })
})
