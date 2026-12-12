const recover = jest.fn()
const logger = { info: jest.fn(), warn: jest.fn() }
jest.mock("../../lib/launch/publish/medusa", () => ({
  containerLaunchDeps: () => ({ logger }),
}))
jest.mock("../../lib/launch/publish/recovery", () => ({
  recoverPublications: (...a: unknown[]) => recover(...a),
}))

import publicationRecovery, { config } from "../publication-recovery"

/** The scheduled job wrapper (product-lifecycle.md section 7.2). */
describe("publication-recovery job", () => {
  beforeEach(() => jest.resetAllMocks())
  const run = () => publicationRecovery({} as any)

  it("runs every 5 minutes under its own name", () => {
    expect(config).toEqual({
      name: "ac-publication-recovery",
      schedule: "*/5 * * * *",
    })
  })

  it("logs counts only when it found pending events, and survives a failure", async () => {
    recover.mockResolvedValueOnce({
      checked: 2,
      applied: 1,
      failed: 1,
      skipped: 0,
    })
    await run()
    expect(recover).toHaveBeenCalledWith({ logger })
    expect(logger.info).toHaveBeenCalledWith("publication.recovery", {
      checked: 2,
      applied: 1,
      failed: 1,
      skipped: 0,
    })

    recover.mockResolvedValueOnce({
      checked: 0,
      applied: 0,
      failed: 0,
      skipped: 0,
    })
    await run()
    expect(logger.info).toHaveBeenCalledTimes(1)

    recover.mockRejectedValueOnce(new TypeError("db down"))
    await run()
    recover.mockRejectedValueOnce("no error object")
    await run()
    expect(logger.warn.mock.calls).toEqual([
      ["publication.recovery_failed", { error: "TypeError" }],
      ["publication.recovery_failed", { error: "unknown" }],
    ])
  })
})
