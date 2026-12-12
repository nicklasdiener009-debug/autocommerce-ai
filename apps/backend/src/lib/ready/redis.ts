import Redis from "ioredis"
import { QUEUE_WAIT_KEY, type ReadyPorts } from "./index"

/** One short-lived connection per call: /ready must not hold sockets open. */
async function withRedis<T>(url: string, fn: (r: Redis) => Promise<T>) {
  const r = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 1500,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
  })
  r.on("error", () => undefined)
  try {
    await r.connect()
    return await fn(r)
  } finally {
    r.disconnect()
  }
}

export function redisPorts(
  url: string | undefined
): Pick<ReadyPorts, "redis" | "queueWaiting"> {
  if (!url) return { redis: null, queueWaiting: null }
  return {
    redis: () => withRedis(url, async (r) => void (await r.ping())),
    queueWaiting: () => withRedis(url, (r) => r.llen(QUEUE_WAIT_KEY)),
  }
}
