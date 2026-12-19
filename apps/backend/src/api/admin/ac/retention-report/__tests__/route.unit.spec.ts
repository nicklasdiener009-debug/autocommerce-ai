const privacy = {
  recentRetentionRuns: jest.fn(),
  purgeExpired: jest.fn(),
  openRequestCaseIds: jest.fn(),
  recordRetentionRun: jest.fn(),
}
const support = { redactExpiredInbound: jest.fn() }
const logger = { info: jest.fn(), warn: jest.fn() }
const scope = {
  resolve: (k: string) =>
    k === "logger" ? logger : k === "privacy_request" ? privacy : support,
}
import { GET, POST } from "../route"

const res = () => {
  const r: any = {}
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

describe("retention report route", () => {
  beforeEach(() => {
    jest.resetAllMocks()
    privacy.purgeExpired.mockResolvedValue({
      contacts_erased: 4,
      privacy_details_cleared: 2,
    })
    privacy.openRequestCaseIds.mockResolvedValue([])
    support.redactExpiredInbound.mockResolvedValue({ cases: 1, redacted: 7 })
  })
  it("lists runs", async () => {
    privacy.recentRetentionRuns.mockResolvedValue([{ id: "rrun_1" }])
    const r = res()
    await GET({ scope } as any, r)
    expect(r.body).toEqual({ runs: [{ id: "rrun_1" }] })
  })
  it("POST is always a dry run, even with DATA_RETENTION=on", async () => {
    process.env.DATA_RETENTION = "on"
    const r = res()
    await POST({ scope } as any, r)
    delete process.env.DATA_RETENTION
    expect(r.body.dry_run).toMatchObject({
      mode: "dry",
      contacts_erased: 4,
      support_messages_redacted: 7,
    })
    expect(privacy.purgeExpired.mock.calls[0][2]).toMatchObject({ dry: true })
    expect(support.redactExpiredInbound.mock.calls[0][1]).toMatchObject({
      dry: true,
    })
  })
})
