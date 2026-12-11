import { createHash } from "node:crypto"
import { anonymiseIp, dailyKeyedHash, redactPersonalText } from "../index"
import { anonymiseRequestLog } from "../request-log"
import { hashedKey } from "../../rate-limit"

describe("anonymiseIp", () => {
  it.each([
    ["203.0.113.77", "203.0.113.0/24"],
    ["203.0.113.77:5443", "203.0.113.0/24"],
    ["::ffff:203.0.113.77", "203.0.113.0/24"],
    ["2001:db8:abcd:1234:5678::1", "2001:db8:abcd::/48"],
    ["[2001:db8:abcd::9]:443", "2001:db8:abcd::/48"],
    ["2001:DB8:ABCD::", "2001:db8:abcd::/48"],
    ["fe80::1%eth0", "fe80:0:0::/48"],
  ])("%s -> %s", (input, out) => {
    expect(anonymiseIp(input)).toBe(out)
  })
  it("never returns a host part", () => {
    expect(anonymiseIp("203.0.113.77")).not.toContain("77")
    expect(anonymiseIp("not an ip")).toBe("unknown")
    expect(anonymiseIp(undefined)).toBe("unknown")
  })
})

describe("dailyKeyedHash", () => {
  const env = { LOG_HASH_SECRET: "s3cret" }
  const d1 = new Date("2026-12-11T10:00:00Z")
  const d1b = new Date("2026-12-11T23:59:59Z")
  const d2 = new Date("2026-12-12T00:00:01Z")
  it("is stable within a UTC day and rotates after it", () => {
    expect(dailyKeyedHash("203.0.113.7", d1, env)).toBe(
      dailyKeyedHash("203.0.113.7", d1b, env)
    )
    expect(dailyKeyedHash("203.0.113.7", d1, env)).not.toBe(
      dailyKeyedHash("203.0.113.7", d2, env)
    )
  })
  it("is not the plain sha256 and depends on the secret", () => {
    const plain = createHash("sha256")
      .update("203.0.113.7")
      .digest("hex")
      .slice(0, 32)
    expect(dailyKeyedHash("203.0.113.7", d1, env)).not.toBe(plain)
    expect(dailyKeyedHash("203.0.113.7", d1, env)).not.toBe(
      dailyKeyedHash("203.0.113.7", d1, { LOG_HASH_SECRET: "other" })
    )
  })
  it("keeps the limiter key free of the address and not guessable by plain sha256", () => {
    const k = hashedKey("ac:rl", "status_fail_ip", "203.0.113.7")
    expect(k).toMatch(/^ac:rl:status_fail_ip:[0-9a-f]{32}$/)
    expect(k).not.toContain("203.0.113.7")
    const plain = createHash("sha256")
      .update("203.0.113.7")
      .digest("hex")
      .slice(0, 32)
    expect(k.endsWith(plain)).toBe(false)
  })
})

describe("redactPersonalText", () => {
  it("removes e-mails, IPs and user agents", () => {
    const out = redactPersonalText(
      "failed for jan@example.com from 203.0.113.7 and 2001:db8::1 ua=Mozilla/5.0 (X11; Linux) Gecko"
    )
    expect(out).not.toMatch(/jan@|203\.0\.113|2001:db8|Mozilla/)
    expect(out).toContain("[email]")
    expect(out).toContain("[ip]")
    expect(out).toContain("[user-agent]")
  })
  it("leaves identifiers and timestamps alone", () => {
    const s = "order_ref=ord_ABC123 at 2026-12-11T10:00:00Z"
    expect(redactPersonalText(s)).toBe(s)
  })
})

describe("anonymiseRequestLog", () => {
  it("replaces req.ip and the user agent before the access log reads them", () => {
    const req: any = {
      ip: "203.0.113.77",
      headers: {
        "user-agent": "Mozilla/5.0 X",
        "x-forwarded-for": "203.0.113.77",
      },
    }
    let called = false
    anonymiseRequestLog(req, {}, () => {
      called = true
    })
    expect(called).toBe(true)
    expect(req.ip).toBe("203.0.113.0/24")
    expect(req.headers["user-agent"]).toBe("redacted")
    // rate limiting still sees the real forwarded header
    expect(req.headers["x-forwarded-for"]).toBe("203.0.113.77")
  })
  it("falls back to the socket address", () => {
    const req: any = { headers: {}, socket: { remoteAddress: "198.51.100.9" } }
    anonymiseRequestLog(req, {}, () => {})
    expect(req.ip).toBe("198.51.100.0/24")
  })
})
