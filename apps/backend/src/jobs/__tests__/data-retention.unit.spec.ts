import dataRetention, { config, runRetention } from "../data-retention"

const logger = { info: jest.fn(), warn: jest.fn() }
const privacy = { purgeExpired: jest.fn() }
const support = { redactExpiredInbound: jest.fn() }
const container = {
  resolve: (k: string) =>
    k === "logger" ? logger : k === "privacy_request" ? privacy : support,
} as never

describe("data retention job", () => {
  beforeEach(() => {
    jest.resetAllMocks()
    privacy.purgeExpired.mockResolvedValue({
      contacts_erased: 2,
      privacy_details_cleared: 1,
    })
    support.redactExpiredInbound.mockResolvedValue({ cases: 1, redacted: 3 })
  })

  it("runs daily", () => {
    expect(config).toEqual({
      name: "ac-data-retention",
      schedule: "30 3 * * *",
    })
  })

  it("passes the policy cutoffs and returns the counts", async () => {
    const now = new Date("2026-12-12T03:30:00Z")
    const counts = await runRetention(container, now)
    expect(counts).toEqual({
      contacts_erased: 2,
      support_messages_redacted: 3,
      privacy_details_cleared: 1,
    })
    expect(privacy.purgeExpired).toHaveBeenCalledWith(
      now,
      expect.objectContaining({ contact_email_days: 365 })
    )
    const before = support.redactExpiredInbound.mock.calls[0][0] as Date
    expect(before.toISOString()).toBe("2024-12-12T03:30:00.000Z")
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("contacts_erased=2")
    )
  })

  it("one failing step does not stop the other and logs only the error name", async () => {
    privacy.purgeExpired.mockRejectedValue(new Error("secret@example.test"))
    const counts = await runRetention(container)
    expect(counts.support_messages_redacted).toBe(3)
    const warned = logger.warn.mock.calls.map((c) => c[0]).join(" ")
    expect(warned).toContain("privacy_purge_failed error=Error")
    expect(warned).not.toContain("secret@example.test")
  })

  it("default export runs without throwing", async () => {
    await expect(dataRetention(container)).resolves.toBeUndefined()
  })
})
