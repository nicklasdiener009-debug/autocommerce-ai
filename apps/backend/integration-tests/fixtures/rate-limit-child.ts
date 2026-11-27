/**
 * One "backend process" for the two-process rate limit test (R-024): its own
 * Redis connection and limiter, the same Redis as the other process.
 * argv: <redisUrl> <prefix> <limit> <hits>. Prints one JSON line.
 */
import {
  RateLimiter,
  RedisRateLimitStore,
} from "../../src/lib/rate-limit/limiter"
import {
  closeRateLimitRedis,
  rateLimitRedis,
} from "../../src/lib/rate-limit/redis"

async function main() {
  const [url, prefix, limit, hits] = process.argv.slice(2)
  const limiter = new RateLimiter(
    new RedisRateLimitStore(() => rateLimitRedis(url)),
    {
      name: "two_process",
      limit: Number(limit),
      windowSeconds: 60,
      failMode: "closed",
    },
    prefix
  )
  // Ready the connection first so both processes really overlap.
  await rateLimitRedis(url)
  process.stdout.write("ready\n")
  await new Promise<void>((r) => process.stdin.once("data", () => r()))
  const results = await Promise.all(
    Array.from({ length: Number(hits) }, () => limiter.hit("cart_shared"))
  )
  process.stdout.write(
    JSON.stringify({
      pid: process.pid,
      allowed: results.filter((r) => r.allowed).length,
      refused: results.filter((r) => !r.allowed).length,
      retryAfter: Math.max(...results.map((r) => r.retryAfterSeconds)),
    }) + "\n"
  )
  await closeRateLimitRedis()
  process.exit(0)
}

main().catch((e) => {
  process.stderr.write(String(e?.message ?? e) + "\n")
  process.exit(1)
})
