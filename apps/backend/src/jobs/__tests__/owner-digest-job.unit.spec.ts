import ownerDigest, { config } from "../owner-digest"

/**
 * B148-04: the weekly owner digest job with a fake mailer and a fake clock.
 * assembleDigest and the Medusa wiring are replaced; the job's own rules are
 * under test: off by default, recipient, language, one key per Amsterdam week.
 */
const mockSend = jest.fn()
const mockFailure = jest.fn()
const mockAssemble = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  containerMailer: () => mockSend,
  recordJobFailure: (...a: unknown[]) => mockFailure(...a),
}))
jest.mock("../../lib/owner-digest/medusa", () => ({
  containerPorts: () => ({}),
}))
jest.mock("../../lib/owner-digest/assemble", () => ({
  ...jest.requireActual("../../lib/owner-digest/assemble"),
  assembleDigest: (...a: unknown[]) => mockAssemble(...a),
}))

const logs: string[] = []
const container: any = {
  resolve: (k: string) => {
    if (k === "logger")
      return {
        info: (m: string) => logs.push(m),
        warn: (m: string) => logs.push(m),
        error: (m: string) => logs.push(m),
      }
    // Modules.LOCKING: run the callback.
    return { execute: async (_k: string, fn: () => Promise<void>) => fn() }
  },
}

const digestFor = (from: string) => ({
  period: { from, to: from },
  generated_at: "x",
  stores: [],
  active_alerts: [],
  active_pauses: [],
  unavailable: [],
})

// The last complete Amsterdam week is chosen by lastWeek(now): real assembly
// for the key, so the fake only returns what the job passes in.
import { lastWeek } from "../../lib/owner-digest/assemble"
beforeEach(() => {
  jest.clearAllMocks()
  logs.length = 0
  mockAssemble.mockImplementation(async (_p: unknown, now: Date) =>
    digestFor(lastWeek(now).from)
  )
})

const ON = {
  OWNER_DIGEST_SCHEDULE: "on",
  OWNER_DIGEST_EMAIL: "o@example.invalid",
}

describe("owner digest job", () => {
  it("is off by default: nothing is read or sent", async () => {
    await ownerDigest(container, {}, new Date("2026-12-14T06:00:00Z"))
    await ownerDigest(
      container,
      { ...ON, OWNER_DIGEST_SCHEDULE: "off" },
      new Date()
    )
    expect(mockAssemble).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it("registers Mondays 06:00 UTC under its name", () => {
    expect(config).toEqual({ name: "ac-owner-digest", schedule: "0 6 * * 1" })
  })

  it("sends once with the week start as idempotency key, English by default", async () => {
    await ownerDigest(container, ON, new Date("2026-12-14T06:00:00Z")) // Monday
    expect(mockSend).toHaveBeenCalledTimes(1)
    const m = mockSend.mock.calls[0][0]
    expect(m).toMatchObject({
      to: "o@example.invalid",
      template: "owner-digest",
      idempotency_key: "owner-digest:2026-12-07",
    })
    expect(m.data.language).toBe("en")
  })

  it("OWNER_DIGEST_LANGUAGE=nl is passed to the template; anything else is en", async () => {
    await ownerDigest(
      container,
      { ...ON, OWNER_DIGEST_LANGUAGE: "nl" },
      new Date("2026-12-14T06:00:00Z")
    )
    await ownerDigest(
      container,
      { ...ON, OWNER_DIGEST_LANGUAGE: "de" },
      new Date("2026-12-14T06:00:00Z")
    )
    expect(mockSend.mock.calls.map((c) => c[0].data.language)).toEqual([
      "nl",
      "en",
    ])
  })

  it("the same week gives the same key on any day, the next week a new one", async () => {
    for (const d of [
      "2026-12-14T06:00:00Z",
      "2026-12-16T12:00:00Z",
      "2026-12-20T22:00:00Z",
    ])
      await ownerDigest(container, ON, new Date(d))
    await ownerDigest(container, ON, new Date("2026-12-21T06:00:00Z"))
    expect(mockSend.mock.calls.map((c) => c[0].idempotency_key)).toEqual([
      "owner-digest:2026-12-07",
      "owner-digest:2026-12-07",
      "owner-digest:2026-12-07",
      "owner-digest:2026-12-14",
    ])
  })

  it("Europe/Amsterdam boundary: the week turns at Monday 00:00 Amsterdam, not at UTC midnight", async () => {
    await ownerDigest(container, ON, new Date("2026-12-13T22:59:00Z")) // Sunday 23:59 Amsterdam: still the week of 11-30
    await ownerDigest(container, ON, new Date("2026-12-13T23:01:00Z")) // Monday 00:01 Amsterdam: week 12-07 is complete
    await ownerDigest(container, ON, new Date("2026-12-20T23:01:00Z")) // next Monday 00:01 Amsterdam
    expect(mockSend.mock.calls.map((c) => c[0].idempotency_key)).toEqual([
      "owner-digest:2026-11-30",
      "owner-digest:2026-12-07",
      "owner-digest:2026-12-14",
    ])
  })

  it("falls back to OWNER_ALERT_EMAIL; with no address it alerts and sends nothing", async () => {
    await ownerDigest(
      container,
      { OWNER_DIGEST_SCHEDULE: "on", OWNER_ALERT_EMAIL: "a@example.invalid" },
      new Date("2026-12-14T06:00:00Z")
    )
    expect(mockSend.mock.calls[0][0].to).toBe("a@example.invalid")
    mockSend.mockClear()
    await ownerDigest(
      container,
      { OWNER_DIGEST_SCHEDULE: "on" },
      new Date("2026-12-14T06:00:00Z")
    )
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockFailure).toHaveBeenCalledWith(container, "ac-owner-digest")
    expect(logs.join("\n")).toContain("no_recipient")
  })

  it("a failing mailer records the job failure and never throws", async () => {
    mockSend.mockRejectedValueOnce(new Error("smtp down"))
    await expect(
      ownerDigest(container, ON, new Date("2026-12-14T06:00:00Z"))
    ).resolves.toBeUndefined()
    expect(mockFailure).toHaveBeenCalledTimes(1)
    expect(logs.join("\n")).toContain("failed")
    expect(logs.join("\n")).not.toContain("smtp down")
  })

  it.each([
    "owner@example.invalid, other@example.invalid",
    "Owner <o@example.invalid>",
    "not-an-address",
    "o@localhost",
  ])("refuses a malformed recipient %p: no send, failure recorded, value not logged", async (to) => {
    await ownerDigest(
      container,
      { ...ON, OWNER_DIGEST_EMAIL: to },
      new Date("2026-12-14T06:00:00Z")
    )
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockAssemble).not.toHaveBeenCalled()
    expect(mockFailure).toHaveBeenCalledWith(container, "ac-owner-digest")
    expect(logs.join("\n")).toContain("invalid_recipient")
    expect(logs.join("\n")).not.toContain(to)
  })
})
