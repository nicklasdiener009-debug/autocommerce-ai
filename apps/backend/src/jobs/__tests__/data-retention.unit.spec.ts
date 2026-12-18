import dataRetention, { config, runRetention } from "../data-retention"

const logger = { info: jest.fn(), warn: jest.fn() }
const privacy = {
  purgeExpired: jest.fn(),
  openRequestCaseIds: jest.fn(),
  recordRetentionRun: jest.fn(),
}
const support = { redactExpiredInbound: jest.fn() }
const container = {
  resolve: (k: string) =>
    k === "logger" ? logger : k === "privacy_request" ? privacy : support,
} as never
const ON = { DATA_RETENTION: "on" }

describe("data retention job", () => {
  beforeEach(() => {
    jest.resetAllMocks()
    privacy.purgeExpired.mockResolvedValue({
      contacts_erased: 2,
      privacy_details_cleared: 1,
    })
    privacy.openRequestCaseIds.mockResolvedValue(["scase_1"])
    privacy.recordRetentionRun.mockResolvedValue(undefined)
    support.redactExpiredInbound.mockResolvedValue({ cases: 1, redacted: 3 })
  })

  it("runs daily off the 03:30 slot", () => {
    expect(config).toEqual({
      name: "ac-data-retention",
      schedule: "50 2 * * *",
    })
  })

  it.each([{}, { DATA_RETENTION: "" }, { DATA_RETENTION: "yes" }])(
    "does nothing unless DATA_RETENTION is on or dry (%j)",
    async (env) => {
      expect(await runRetention(container, new Date(), env)).toBeNull()
      expect(privacy.purgeExpired).not.toHaveBeenCalled()
      expect(support.redactExpiredInbound).not.toHaveBeenCalled()
      expect(privacy.recordRetentionRun).not.toHaveBeenCalled()
    }
  )

  it("on: passes cutoffs, exclusions, writes an audit row, returns counts", async () => {
    const now = new Date("2026-12-12T03:30:00Z")
    const counts = await runRetention(container, now, ON)
    expect(counts).toMatchObject({
      mode: "on",
      contacts_erased: 2,
      support_messages_redacted: 3,
      privacy_details_cleared: 1,
    })
    expect(privacy.purgeExpired).toHaveBeenCalledWith(
      now,
      expect.objectContaining({ contact_email_days: 365 }),
      { dry: false }
    )
    const [before, opts] = support.redactExpiredInbound.mock.calls[0]
    expect((before as Date).toISOString()).toBe("2024-12-12T03:30:00.000Z")
    expect(opts).toEqual({ dry: false, exclude_case_ids: ["scase_1"] })
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "on", failed_steps: 0 })
    )
  })

  it("dry: asks for counts only and records a dry row", async () => {
    await runRetention(container, new Date(), { DATA_RETENTION: "dry" })
    expect(privacy.purgeExpired.mock.calls[0][2]).toEqual({ dry: true })
    expect(support.redactExpiredInbound.mock.calls[0][1].dry).toBe(true)
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "dry" })
    )
  })

  it("warns about an ignored env value naming the variable only", async () => {
    await runRetention(container, new Date(), {
      ...ON,
      RETENTION_CONTACT_EMAIL_DAYS: "7",
    })
    expect(logger.warn).toHaveBeenCalledWith(
      "[retention] env_ignored variable=RETENTION_CONTACT_EMAIL_DAYS"
    )
  })

  it("one failing step does not stop the other, is counted and logs only the error name", async () => {
    privacy.purgeExpired.mockRejectedValue(new Error("secret@example.test"))
    const counts = await runRetention(container, new Date(), ON)
    expect(counts?.support_messages_redacted).toBe(3)
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ failed_steps: 1 })
    )
    const warned = logger.warn.mock.calls.map((c) => c[0]).join(" ")
    expect(warned).toContain("privacy_purge_failed error=Error")
    expect(warned).not.toContain("secret@example.test")
  })

  it("a failing support redaction is counted, the audit row still written, and only the error name is logged", async () => {
    support.redactExpiredInbound.mockRejectedValue(
      new Error("secret@example.test")
    )
    const counts = await runRetention(container, new Date(), ON)
    expect(counts?.contacts_erased).toBe(2)
    expect(counts?.support_messages_redacted).toBe(0)
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ failed_steps: 1 })
    )
    const warned = logger.warn.mock.calls.map((c) => c[0]).join(" ")
    expect(warned).toContain("support_redact_failed error=Error")
    expect(warned).not.toContain("secret@example.test")
  })

  it("a failing audit row is warned about by name and the sweep still returns its counts", async () => {
    privacy.recordRetentionRun.mockRejectedValue(new TypeError("db down"))
    const counts = await runRetention(container, new Date(), ON)
    expect(counts?.contacts_erased).toBe(2)
    const warned = logger.warn.mock.calls.map((c) => c[0]).join(" ")
    expect(warned).toContain("audit_row_failed error=TypeError")
    expect(warned).not.toContain("db down")
  })

  it("logs error=unknown when a step rejects with a non-Error value", async () => {
    privacy.purgeExpired.mockRejectedValue("boom")
    support.redactExpiredInbound.mockRejectedValue("boom")
    privacy.recordRetentionRun.mockRejectedValue("boom")
    await runRetention(container, new Date(), ON)
    const warned = logger.warn.mock.calls.map((c) => c[0])
    expect(warned).toEqual(
      expect.arrayContaining([
        "[retention] privacy_purge_failed error=unknown",
        "[retention] support_redact_failed error=unknown",
        "[retention] audit_row_failed error=unknown",
      ])
    )
  })

  it("default export is a no-op without the switch", async () => {
    await expect(dataRetention(container)).resolves.toBeUndefined()
  })
})
