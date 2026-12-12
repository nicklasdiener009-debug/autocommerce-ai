import { resetSweepCursor, sweepCampaigns, sweepMax } from "../flows"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"

/**
 * SEC-0915-22 regression: the sweep used to read only the newest 100
 * campaigns. It now pages oldest first through every campaign that still
 * needs work, until none is left or the run cap is reached. The per-campaign
 * sync is made to fail fast here (getCampaign throws), so this covers paging,
 * the cap and failure isolation; the real sync runs in the HTTP spec.
 */
function fakeOps(total: number) {
  const rows = Array.from({ length: total }, (_, i) => ({
    id: `mcamp_${String(i).padStart(4, "0")}`,
    store_id: "sc_A",
  }))
  const pages: (string | null)[] = []
  const synced: string[] = []
  const svc = {
    sweepPage: jest.fn(async (after: string | null, limit: number) => {
      pages.push(after)
      const start =
        after === null ? 0 : rows.findIndex((r) => r.id === after) + 1
      const campaigns = rows.slice(start, start + limit)
      return {
        campaigns,
        next:
          campaigns.length === limit
            ? campaigns[campaigns.length - 1].id
            : null,
      }
    }),
    getCampaign: jest.fn(async (_s: string, id: string) => {
      synced.push(id)
      throw new Error("sync not under test")
    }),
  }
  const container = {
    resolve: (k: string) => (k === MARKETING_OPS_MODULE ? svc : undefined),
  }
  return { svc, container, pages, synced, rows }
}

describe("sweepCampaigns paging (SEC-0915-22)", () => {
  const now = new Date("2026-12-12T00:00:00Z")
  beforeEach(() => resetSweepCursor())

  it("L-2: a capped run resumes where it stopped, then wraps to the oldest, each once", async () => {
    const f = fakeOps(250)
    await sweepCampaigns(f.container, now, { page_size: 100, max: 100 })
    expect(f.synced).toHaveLength(100)
    f.synced.length = 0
    await sweepCampaigns(f.container, now, { page_size: 100, max: 100 })
    expect(f.synced[0]).toBe("mcamp_0100")
    expect(f.synced[99]).toBe("mcamp_0199")
    f.synced.length = 0
    const r = await sweepCampaigns(f.container, now, {
      page_size: 100,
      max: 100,
    })
    // resumes at 0200, reaches the end (50 rows), wraps for 50 more
    expect(f.synced.slice(0, 50)).toEqual(f.rows.slice(200).map((x) => x.id))
    expect(f.synced.slice(50)).toEqual(f.rows.slice(0, 50).map((x) => x.id))
    expect(r).toMatchObject({ scanned: 100, capped: true })
  })

  it("L-2: wrapping stops at the first campaign already synced in the run", async () => {
    const f = fakeOps(250)
    await sweepCampaigns(f.container, now, { page_size: 100, max: 100 }) // saves cursor after 0099
    f.synced.length = 0
    const r = await sweepCampaigns(f.container, now, {
      page_size: 100,
      max: 1000,
    })
    expect(r.scanned).toBe(250)
    expect(new Set(f.synced).size).toBe(250)
    // finished run clears the cursor: next run starts at the oldest
    f.synced.length = 0
    await sweepCampaigns(f.container, now, { page_size: 100, max: 10 })
    expect(f.synced[0]).toBe("mcamp_0000")
  })

  it("reaches campaigns beyond the first 100, each once, oldest first", async () => {
    const f = fakeOps(250)
    const r = await sweepCampaigns(f.container, now, {
      page_size: 100,
      max: 10_000,
    })
    expect(r).toEqual({ reports: [], scanned: 250, failed: 250, capped: false })
    expect(f.synced).toEqual(f.rows.map((x) => x.id))
    expect(f.pages).toEqual([null, "mcamp_0099", "mcamp_0199"])
  })

  it("stops at the run cap and says so", async () => {
    const f = fakeOps(250)
    const r = await sweepCampaigns(f.container, now, {
      page_size: 100,
      max: 150,
    })
    expect(r).toMatchObject({ scanned: 150, capped: true })
    expect(f.svc.sweepPage.mock.calls.map((c) => c[1])).toEqual([100, 50])
  })

  it("an exact fit is not capped once the last page is empty", async () => {
    const f = fakeOps(100)
    expect(
      await sweepCampaigns(f.container, now, { page_size: 100 })
    ).toMatchObject({ scanned: 100, capped: false })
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
