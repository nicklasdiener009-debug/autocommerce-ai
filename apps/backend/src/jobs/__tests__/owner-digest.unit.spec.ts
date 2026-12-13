const send = jest.fn()
const assemble = jest.fn()
const failure = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  containerMailer: () => send,
  recordJobFailure: (...a: unknown[]) => failure(...a),
}))
jest.mock("../../lib/owner-digest/assemble", () => ({
  ...jest.requireActual("../../lib/owner-digest/assemble"),
  assembleDigest: (...a: unknown[]) => assemble(...a),
}))
jest.mock("../../lib/owner-digest/medusa", () => ({
  containerPorts: () => ({}),
}))

import job, { config } from "../owner-digest"

const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() }
const locking = {
  execute: jest.fn(async (_k: string, fn: () => Promise<unknown>) => fn()),
}
// Medusa notification records by idempotency key (B140-05 G3).
let records: { status: string; created_at: Date }[] = []
const notification = {
  listNotifications: jest.fn(async () => records),
}
const container = {
  resolve: (k: string) =>
    k === "locking" ? locking : k === "notification" ? notification : logger,
} as never
// Monday 14 Dec 2026, 06:00 UTC: last week is 7 to 13 Dec.
const MON = new Date("2026-12-14T06:00:00Z")

describe("owner digest job", () => {
  beforeEach(() => {
    send.mockReset()
    assemble.mockReset()
    failure.mockReset()
    records = []
    assemble.mockResolvedValue({
      period: { from: "2026-12-07", to: "2026-12-13" },
      stores: [],
    })
  })
  it("runs hourly so a failed week is retried (B140-05 G3)", () =>
    expect(config).toEqual({ name: "ac-owner-digest", schedule: "0 * * * *" }))
  it("does nothing while off", async () => {
    await job(container, { OWNER_DIGEST_EMAIL: "o@example.test" })
    expect(assemble).not.toHaveBeenCalled()
  })
  it("sends once per week to the owner address", async () => {
    await job(
      container,
      {
        OWNER_DIGEST_SCHEDULE: "on",
        OWNER_DIGEST_EMAIL: "o@example.test",
      },
      MON
    )
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "o@example.test",
        template: "owner-digest",
        idempotency_key: "owner-digest:2026-12-07",
      })
    )
  })
  it("falls back to the alert address and skips without any", async () => {
    await job(
      container,
      {
        OWNER_DIGEST_SCHEDULE: "on",
        OWNER_ALERT_EMAIL: "a@example.test",
      },
      MON
    )
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@example.test" })
    )
    send.mockReset()
    await job(container, { OWNER_DIGEST_SCHEDULE: "on" }, MON)
    expect(send).not.toHaveBeenCalled()
    // switched on without an address counts as a job failure
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
  })
  it("sends inside a per-week lock", async () => {
    await job(
      container,
      {
        OWNER_DIGEST_SCHEDULE: "on",
        OWNER_DIGEST_EMAIL: "o@example.test",
      },
      MON
    )
    expect(locking.execute).toHaveBeenCalledWith(
      "owner-digest:2026-12-07",
      expect.any(Function),
      expect.anything()
    )
  })
  it("never throws when sending fails", async () => {
    send.mockRejectedValue(new Error("x"))
    await expect(
      job(
        container,
        {
          OWNER_DIGEST_SCHEDULE: "on",
          OWNER_DIGEST_EMAIL: "o@example.test",
        },
        MON
      )
    ).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalled()
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
  })
  it("logs error=unknown when sending rejects with a non-Error value", async () => {
    send.mockRejectedValue("boom")
    await job(
      container,
      {
        OWNER_DIGEST_SCHEDULE: "on",
        OWNER_DIGEST_EMAIL: "o@example.test",
      },
      MON
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("unknown")
    )
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
  })
  it("reads the process environment when none is passed (off by default)", async () => {
    const saved = process.env.OWNER_DIGEST_SCHEDULE
    delete process.env.OWNER_DIGEST_SCHEDULE
    try {
      await job(container)
      expect(assemble).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally {
      if (saved !== undefined) process.env.OWNER_DIGEST_SCHEDULE = saved
    }
  })

  // B140-05 G3: one cron run a week meant a single failure lost the digest
  // for the whole week. Hourly runs retry it, and the Medusa notification
  // record for the week key decides: sent = done, in flight or uncertain =
  // never a second send.
  const on = {
    OWNER_DIGEST_SCHEDULE: "on",
    OWNER_DIGEST_EMAIL: "o@example.test",
  }
  it("retries a failed week on a later run (Tuesday) with the same key", async () => {
    records = [
      { status: "failure", created_at: new Date("2026-12-14T06:00:01Z") },
    ]
    await job(container, on, new Date("2026-12-15T09:00:00Z"))
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotency_key: "owner-digest:2026-12-07" })
    )
  })
  it("sends nothing and assembles nothing once the week was sent", async () => {
    records = [
      { status: "success", created_at: new Date("2026-12-14T06:00:01Z") },
    ]
    await job(container, on, new Date("2026-12-14T07:00:00Z"))
    expect(send).not.toHaveBeenCalled()
    expect(assemble).not.toHaveBeenCalled()
    expect(failure).not.toHaveBeenCalled()
  })
  it("never re-sends a send whose outcome is unknown (crash mid-send)", async () => {
    records = [
      { status: "pending", created_at: new Date("2026-12-14T06:00:01Z") },
    ]
    await job(container, on, new Date("2026-12-14T08:00:00Z"))
    expect(send).not.toHaveBeenCalled()
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("owner_digest.uncertain")
    )
  })
  it("leaves a young pending send to the sender in flight", async () => {
    records = [
      { status: "pending", created_at: new Date("2026-12-14T07:59:00Z") },
    ]
    await job(container, on, new Date("2026-12-14T08:00:00Z"))
    expect(send).not.toHaveBeenCalled()
    expect(failure).not.toHaveBeenCalled()
  })
  it("keeps the first send at Monday 06:00 UTC", async () => {
    await job(container, on, new Date("2026-12-14T05:00:00Z"))
    expect(assemble).not.toHaveBeenCalled()
  })
})
