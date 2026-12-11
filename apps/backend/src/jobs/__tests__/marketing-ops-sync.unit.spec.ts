import marketingOpsSync, { config } from "../marketing-ops-sync"
import { sweepCampaigns } from "../../workflows/marketing-ops/flows"

jest.mock("../../workflows/marketing-ops/flows", () => ({
  sweepCampaigns: jest.fn(),
}))

const logger = { info: jest.fn(), error: jest.fn() }
const container = { resolve: () => logger } as never

describe("marketing-ops-sync job", () => {
  beforeEach(() => jest.clearAllMocks())

  it("logs counts only", async () => {
    ;(sweepCampaigns as jest.Mock).mockResolvedValue([
      { findings: ["a", "b"] },
      { findings: [] },
    ])
    await marketingOpsSync(container)
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("campaigns=2")
    )
    expect(config).toEqual({
      name: "ac-marketing-ops-sync",
      schedule: "17 * * * *",
    })
  })

  it("logs a failure code without throwing", async () => {
    ;(sweepCampaigns as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error("x"), { code: "boom" })
    )
    await marketingOpsSync(container)
    ;(sweepCampaigns as jest.Mock).mockRejectedValueOnce(new Error("y"))
    await marketingOpsSync(container)
    expect(logger.error.mock.calls.map((c) => c[0])).toEqual([
      expect.stringContaining("boom"),
      expect.stringContaining("unknown"),
    ])
  })
})
