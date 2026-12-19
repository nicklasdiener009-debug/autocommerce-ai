import dataRetention, { config, runRetention } from "../data-retention"

const logger = { info: jest.fn(), warn: jest.fn() }
const privacy = {
  purgeExpired: jest.fn(),
  openRequestCaseIds: jest.fn(),
  recordRetentionRun: jest.fn(),
}
const support = { redactExpiredInbound: jest.fn() }
const orders = { listAndCountOrders: jest.fn(), updateOrders: jest.fn() }
const orderAccess = { redactExpiredDeadLetters: jest.fn() }
const container = {
  resolve: (k: string) =>
    k === "logger"
      ? logger
      : k === "privacy_request"
        ? privacy
        : k === "order"
          ? orders
          : k === "order_access"
            ? orderAccess
            : support,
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
    orders.listAndCountOrders.mockResolvedValue([[], 0])
    orders.updateOrders.mockResolvedValue([])
    orderAccess.redactExpiredDeadLetters.mockResolvedValue({ redacted: 0 })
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

  it("G5: anonymises order e-mails past the fiscal period (1 Jan, 10 years back) and records the count", async () => {
    orders.listAndCountOrders
      .mockResolvedValueOnce([[{ id: "order_1" }, { id: "order_2" }], 2])
      .mockResolvedValue([[], 0])
    const now = new Date("2034-03-01T02:50:00Z")
    const counts = await runRetention(container, now, ON)
    expect(counts?.order_emails_anonymised).toBe(2)
    const [filter] = orders.listAndCountOrders.mock.calls[0]
    expect(filter.created_at.$lt.toISOString()).toBe("2024-01-01T00:00:00.000Z")
    expect(filter.updated_at.$lt.toISOString()).toBe("2024-01-01T00:00:00.000Z")
    expect(orders.updateOrders).toHaveBeenCalledWith([
      { id: "order_1", email: "anonymised@anonymised.invalid" },
      { id: "order_2", email: "anonymised@anonymised.invalid" },
    ])
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ order_emails_anonymised: 2, failed_steps: 0 })
    )
  })

  it("G5: dry only counts, a shorter RETENTION_ORDER_EMAIL_YEARS is ignored, a longer one applies", async () => {
    orders.listAndCountOrders.mockResolvedValue([[], 4])
    const now = new Date("2034-03-01T02:50:00Z")
    const dry = await runRetention(container, now, {
      DATA_RETENTION: "dry",
      RETENTION_ORDER_EMAIL_YEARS: "7",
    })
    expect(dry?.order_emails_anonymised).toBe(4)
    expect(orders.updateOrders).not.toHaveBeenCalled()
    expect(
      orders.listAndCountOrders.mock.calls[0][0].created_at.$lt.toISOString()
    ).toBe("2024-01-01T00:00:00.000Z")
    expect(logger.warn).toHaveBeenCalledWith(
      "[retention] env_ignored variable=RETENTION_ORDER_EMAIL_YEARS"
    )
    orders.listAndCountOrders.mockClear()
    await runRetention(container, now, {
      DATA_RETENTION: "dry",
      RETENTION_ORDER_EMAIL_YEARS: "12",
    })
    expect(
      orders.listAndCountOrders.mock.calls[0][0].created_at.$lt.toISOString()
    ).toBe("2022-01-01T00:00:00.000Z")
  })

  it("G5: a failing order step is counted and logged by error name only", async () => {
    orders.listAndCountOrders.mockRejectedValue(new Error("a@b.test"))
    const counts = await runRetention(container, new Date(), ON)
    expect(counts?.support_messages_redacted).toBe(3)
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ failed_steps: 1 })
    )
    const warned = logger.warn.mock.calls.map((c) => c[0]).join(" ")
    expect(warned).toContain("order_email_failed error=Error")
    expect(warned).not.toContain("a@b.test")
  })

  it("G5: a non-Error rejection in the order step logs error=unknown", async () => {
    orders.listAndCountOrders.mockRejectedValue("boom")
    await runRetention(container, new Date(), ON)
    const warned = logger.warn.mock.calls.map((c) => c[0])
    expect(warned).toContain("[retention] order_email_failed error=unknown")
  })

  it("default export is a no-op without the switch", async () => {
    await expect(dataRetention(container)).resolves.toBeUndefined()
  })

  it("B170-01: redacts webhook dead letters with the closed (30d) and open (90d) cutoffs, dry passes through", async () => {
    const now = new Date("2026-12-19T02:50:00Z")
    orderAccess.redactExpiredDeadLetters.mockResolvedValue({ redacted: 4 })
    const counts = await runRetention(container, now, ON)
    expect(counts?.webhook_letters_redacted).toBe(4)
    expect(orderAccess.redactExpiredDeadLetters).toHaveBeenCalledWith(
      new Date("2026-11-19T02:50:00Z"),
      new Date("2026-09-20T02:50:00Z"),
      { dry: false }
    )
    expect(privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ webhook_letters_redacted: 4, failed_steps: 0 })
    )
    await runRetention(container, now, { DATA_RETENTION: "dry" })
    expect(orderAccess.redactExpiredDeadLetters).toHaveBeenLastCalledWith(
      expect.any(Date),
      expect.any(Date),
      { dry: true }
    )
  })

  it("B170-01: env may shorten the dead-letter windows only, and a failing step is isolated", async () => {
    const now = new Date("2026-12-19T00:00:00Z")
    await runRetention(container, now, {
      ...ON,
      // longer than the default: ignored; shorter: applies
      RETENTION_WEBHOOK_LETTER_CLOSED_DAYS: "31",
      RETENTION_WEBHOOK_LETTER_OPEN_DAYS: "60",
    })
    expect(orderAccess.redactExpiredDeadLetters).toHaveBeenCalledWith(
      new Date("2026-11-19T00:00:00Z"),
      new Date("2026-10-20T00:00:00Z"),
      { dry: false }
    )
    orderAccess.redactExpiredDeadLetters.mockRejectedValue(new TypeError("x"))
    const counts = await runRetention(container, now, ON)
    expect(counts?.contacts_erased).toBe(2)
    expect(privacy.recordRetentionRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ failed_steps: 1, webhook_letters_redacted: 0 })
    )
    expect(logger.warn.mock.calls.map((c) => c[0])).toContain(
      "[retention] webhook_letter_failed error=TypeError"
    )
  })
})
