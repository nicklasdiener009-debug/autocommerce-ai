import {
  emailEventsSecret,
  parseEmailEvents,
  signEmailEvents,
  verifyEmailEvents,
} from "../bounce-events"

const SECRET = "s".repeat(40)
const NOW = 1_800_000_000_000

describe("email events signature", () => {
  const body = '{"events":[]}'
  it("accepts a fresh valid signature", () => {
    const h = signEmailEvents(SECRET, NOW / 1000, body)
    expect(verifyEmailEvents(SECRET, h, body, NOW)).toBe(true)
  })
  it("refuses wrong secret, body, age, format and type", () => {
    const h = signEmailEvents(SECRET, NOW / 1000, body)
    expect(verifyEmailEvents("x".repeat(40), h, body, NOW)).toBe(false)
    expect(verifyEmailEvents(SECRET, h, body + " ", NOW)).toBe(false)
    expect(verifyEmailEvents(SECRET, h, body, NOW + 301_000)).toBe(false)
    expect(verifyEmailEvents(SECRET, "t=1,v1=zz", body, NOW)).toBe(false)
    expect(verifyEmailEvents(SECRET, undefined, body, NOW)).toBe(false)
    expect(verifyEmailEvents(SECRET, "x".repeat(400), body, NOW)).toBe(false)
  })
  it("needs a configured secret of 32+ characters", () => {
    expect(emailEventsSecret({})).toBeNull()
    expect(emailEventsSecret({ AC_EMAIL_EVENTS_SECRET: "short" })).toBeNull()
    expect(emailEventsSecret({ AC_EMAIL_EVENTS_SECRET: SECRET })).toBe(SECRET)
  })
})

describe("parseEmailEvents", () => {
  const ev = (o: Record<string, unknown>) => ({
    store_id: "store_1",
    address: "a@example.com",
    ...o,
  })
  it("maps hard bounces and complaints, ignores soft bounces and others", () => {
    const r = parseEmailEvents({
      events: [
        ev({ type: "bounce", bounce_type: "hard" }),
        ev({ type: "bounce", bounce_type: "permanent" }),
        ev({ type: "bounce", bounce_type: "soft" }),
        ev({ type: "complaint" }),
        ev({ type: "delivered" }),
      ],
    })
    expect(r).toEqual({
      ok: true,
      ignored: 2,
      events: [
        {
          store_id: "store_1",
          address: "a@example.com",
          reason: "hard_bounce",
        },
        {
          store_id: "store_1",
          address: "a@example.com",
          reason: "hard_bounce",
        },
        { store_id: "store_1", address: "a@example.com", reason: "complaint" },
      ],
    })
  })
  it("refuses malformed payloads", () => {
    for (const b of [
      null,
      {},
      { events: [] },
      { events: [ev({ store_id: "bad id" })] },
      { events: [ev({ address: "" })] },
      { events: [ev({ type: "bounce", bounce_type: "weird" })] },
      { events: ["x"] },
    ])
      expect(parseEmailEvents(b)).toEqual({ ok: false, code: "bad_payload" })
    expect(
      parseEmailEvents({ events: Array(101).fill(ev({ type: "complaint" })) })
    ).toEqual({ ok: false, code: "too_many" })
  })
})
