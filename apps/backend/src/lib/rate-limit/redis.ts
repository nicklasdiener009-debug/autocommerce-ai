import Redis from "ioredis"
import type { RedisLike } from "./limiter"

/**
 * One Redis connection per process for the rate limiters (REDIS_URL, the same
 * Redis 7 Medusa uses). Commands fail fast instead of queueing while Redis is
 * unreachable, so an outage turns into the limiter's fail mode within about
 * half a second rather than a hanging request.
 */

const COMMAND_TIMEOUT_MS = 500
const READY_TIMEOUT_MS = 1000

let client: Redis | null = null
let clientUrl: string | null = null

function connect(url: string): Redis {
  const c = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: COMMAND_TIMEOUT_MS,
    connectTimeout: 2000,
    connectionName: "ac-rate-limit",
    // Reconnect with a capped backoff; never give up for good.
    retryStrategy: (times) => Math.min(times * 200, 2000),
    lazyConnect: false,
  })
  // Without a listener ioredis prints every connection error; the limiter
  // logs its own `rate_limit.unavailable` instead.
  c.on("error", () => undefined)
  return c
}

function waitReady(c: Redis, timeoutMs: number): Promise<void> {
  if (c.status === "ready") {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer)
      c.off("ready", onReady)
      err ? reject(err) : resolve()
    }
    const onReady = () => done()
    const timer = setTimeout(
      () => done(new Error("redis not ready")),
      timeoutMs
    )
    c.once("ready", onReady)
  })
}

/** Returns the shared client for `url`, waiting briefly for the connection. */
export async function rateLimitRedis(url: string): Promise<RedisLike> {
  if (!client || clientUrl !== url) {
    client?.disconnect()
    client = connect(url)
    clientUrl = url
  }
  await waitReady(client, READY_TIMEOUT_MS)
  return client as unknown as RedisLike
}

/** Closes the shared client (tests, graceful shutdown). */
export async function closeRateLimitRedis(): Promise<void> {
  const c = client
  client = null
  clientUrl = null
  if (c) {
    await c.quit().catch(() => c.disconnect())
  }
}
