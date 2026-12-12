const send = jest.fn()
const assemble = jest.fn()
const failure = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  containerMailer: () => send,
  recordJobFailure: (...a: unknown[]) => failure(...a),
}))
jest.mock("../../lib/owner-digest/assemble", () => ({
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
const container = {
  resolve: (k: string) => (k === "locking" ? locking : logger),
} as never

describe("owner digest job", () => {
  beforeEach(() => {
    send.mockReset()
    assemble.mockReset()
    assemble.mockResolvedValue({
      period: { from: "2026-12-07", to: "2026-12-13" },
      stores: [],
    })
  })
  it("is weekly", () =>
    expect(config).toEqual({ name: "ac-owner-digest", schedule: "0 6 * * 1" }))
  it("does nothing while off", async () => {
    await job(container, { OWNER_DIGEST_EMAIL: "o@example.test" })
    expect(assemble).not.toHaveBeenCalled()
  })
  it("sends once per week to the owner address", async () => {
    await job(container, {
      OWNER_DIGEST_SCHEDULE: "on",
      OWNER_DIGEST_EMAIL: "o@example.test",
    })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "o@example.test",
        template: "owner-digest",
        idempotency_key: "owner-digest:2026-12-07",
      })
    )
  })
  it("falls back to the alert address and skips without any", async () => {
    await job(container, {
      OWNER_DIGEST_SCHEDULE: "on",
      OWNER_ALERT_EMAIL: "a@example.test",
    })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@example.test" })
    )
    send.mockReset()
    await job(container, { OWNER_DIGEST_SCHEDULE: "on" })
    expect(send).not.toHaveBeenCalled()
    // switched on without an address counts as a job failure
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
  })
  it("sends inside a per-week lock", async () => {
    await job(container, {
      OWNER_DIGEST_SCHEDULE: "on",
      OWNER_DIGEST_EMAIL: "o@example.test",
    })
    expect(locking.execute).toHaveBeenCalledWith(
      "owner-digest:2026-12-07",
      expect.any(Function),
      expect.anything()
    )
  })
  it("never throws when sending fails", async () => {
    send.mockRejectedValue(new Error("x"))
    await expect(
      job(container, {
        OWNER_DIGEST_SCHEDULE: "on",
        OWNER_DIGEST_EMAIL: "o@example.test",
      })
    ).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalled()
    expect(failure).toHaveBeenCalledWith(container, "ac-owner-digest")
  })
  it("logs error=unknown when sending rejects with a non-Error value", async () => {
    send.mockRejectedValue("boom")
    await job(container, {
      OWNER_DIGEST_SCHEDULE: "on",
      OWNER_DIGEST_EMAIL: "o@example.test",
    })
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
})
