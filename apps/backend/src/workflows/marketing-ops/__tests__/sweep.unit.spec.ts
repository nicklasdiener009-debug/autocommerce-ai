import { sweepCampaigns, sweepMax } from "../flows"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"

/**
 * SEC-0915-22 regression: the sweep used to read only the newest 100
 * campaigns. It now pages oldest first through every campaign that still
 * needs work, until none is left or the run cap is reached. The per-campaign
 * sync is made to fail fast here (getCampaign throws), so this covers paging,
 * the cap and failure isolation; the real sync runs in the HTTP spec.
 */
function fakeOps(total: number) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: `mcamp_${String(i).padStart(4, "0")}`, store_id: "sc_A" }))
  const pages: (string | null)[] = []
  const synced: string[] = []
  const svc = {
    sweepPage: jest.fn(async (after: string | null, limit: number) => {
      pages.push(after)
      const start = after === null ? 0 : rows.findIndex((r) => r.id === after) + 1
      const campaigns = rows.slice(start, start + limit)
      return { campaigns, next: campaigns.length === limit ? campaigns[campaigns.length - 1].id : null }
    }),
    getCampaign: jest.fn(async (_s: string, id: string) => {
      synced.push(id)
      throw new Error("sync not under test")
    }),
  }
  const container = { resolve: (k: string) => (k === MARKETING_OPS_MODULE ? svc : undefined) }
  return { svc, container, pages, synced, rows }
}

describe("sweepCampaigns paging (SEC-0915-22)", () => {
  const now = new Date("2026-12-12T00:00:00Z")

  it("reaches campaigns beyond the first 100, each once, oldest first", async () => {
    const f = fakeOps(250)
    const r = await sweepCampaigns(f.container, now, { page_size: 100, max: 10_000 })
    expect(r).toEqual({ reports: [], scanned: 250, failed: 250, capped: false })
    expect(f.synced).toEqual(f.rows.map((x) => x.id))
    expect(f.pages).toEqual([null, "mcamp_0099", "mcamp_0199"])
  })

  it("stops at the run cap and says so", async () => {
    const f = fakeOps(250)
    const r = await sweepCampaigns(f.container, now, { page_size: 100, max: 150 })
    expect(r).toMatchObject({ scanned: 150, capped: true })
    expect(f.svc.sweepPage.mock.calls.map((c) => c[1])).toEqual([100, 50])
  })

  it("an exact fit is not capped once the last page is empty", async () => {
    const f = fakeOps(100)
    expect(await sweepCampaigns(f.container, now, { page_size: 100 })).toMatchObject({ scanned: 100, capped: false })
  })

  it("reads the cap from MARKETING_SWEEP_MAX with a safe default", () => {
    const saved = process.env.MARKETING_SWEEP_MAX
    try {
      delete process.env.MARKETING_SWEEP_MAX
      expect(sweepMax()).toBe(5000)
      process.env.MARKETING_SWEEP_MAX = "12"
      expect(sweepMax()).toBe(12)
      process.env.MARKETING_SWEEP_MAX = "-3"
      expect(sweepMax()).toBe(5000)
      process.env.MARKETING_SWEEP_MAX = "1e9"
      expect(sweepMax()).toBe(100_000)
    } finally {
      if (saved === undefined) delete process.env.MARKETING_SWEEP_MAX
      else process.env.MARKETING_SWEEP_MAX = saved
    }
  })
})
