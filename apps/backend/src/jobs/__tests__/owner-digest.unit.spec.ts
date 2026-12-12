const send = jest.fn()
const assemble = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({ containerMailer: () => send }))
jest.mock("../../lib/owner-digest/assemble", () => ({
  assembleDigest: (...a: unknown[]) => assemble(...a),
}))
jest.mock("../../lib/owner-digest/medusa", () => ({
  containerPorts: () => ({}),
}))

import job, { config } from "../owner-digest"

const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() }
const container = { resolve: () => logger } as never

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
  })
})
