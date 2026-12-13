/** B143-02: the blocked-target alert event (game-day scenario 10). */
import { createSafeHttpClient } from ".."

it("logs ssrf.blocked with host and reason code only", async () => {
  const lines: { m: string; f: Record<string, unknown> }[] = []
  const c = createSafeHttpClient({
    supplierId: "ssrf-event",
    rateLimit: { requests_per_minute: 6000, max_concurrent: 2 },
    env: { SUPPLIER_FEED_HOSTS: "feed.example.test" },
    sleep: async () => undefined,
    resolve: async () => [{ address: "169.254.169.254", family: 4 }],
    logger: {
      info() {},
      warn: (m: string, f?: Record<string, unknown>) =>
        void lines.push({ m, f: f ?? {} }),
    },
  } as never)
  await expect(
    c.get({ url: "https://feed.example.test/f.csv?token=secret" }, "feed")
  ).rejects.toMatchObject({ code: "host_not_allowed" })
  const hit = lines.find((l) => l.m === "ssrf.blocked")
  expect(hit?.f).toEqual({
    host: "feed.example.test",
    code: "host_not_allowed",
    attempt: 0,
  })
  expect(JSON.stringify(lines)).not.toContain("secret")
})
