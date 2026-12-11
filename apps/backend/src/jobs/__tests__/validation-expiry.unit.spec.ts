const sweep = jest.fn()
const logger = { info: jest.fn(), warn: jest.fn() }
jest.mock("../../lib/validation/expiry/medusa", () => ({
  EXPIRY_ACTOR: { actor_type: "system", actor_id: "validation-expiry" },
  containerSweepDeps: () => ({ logger }),
}))
jest.mock("../../lib/validation/expiry/sweep", () => ({
  sweepExpiry: (...a: unknown[]) => sweep(...a),
}))

import validationExpiry, { EXPIRY_BATCH, config } from "../validation-expiry"

/** The scheduled job wrapper (product-lifecycle.md section 7.1). */
describe("validation-expiry job", () => {
  beforeEach(() => jest.resetAllMocks())
  const run = () => validationExpiry({} as any)
  const after = () => sweep.mock.calls.at(-1)![1].after

  it("runs every 10 minutes under its own name", () => {
    expect(config).toEqual({
      name: "ac-validation-expiry",
      schedule: "*/10 * * * *",
    })
  })

  it("continues where the last sweep stopped, also after a failure", async () => {
    sweep.mockResolvedValueOnce({ counts: { checked: 200 }, next: "splink_9" })
    await run()
    expect(sweep.mock.calls[0][1]).toEqual({
      actor: { actor_type: "system", actor_id: "validation-expiry" },
      after: null,
      limit: EXPIRY_BATCH,
    })
    expect(logger.info).toHaveBeenCalledWith("validation_expiry.sweep", {
      checked: 200,
    })

    sweep.mockRejectedValueOnce(new TypeError("Tasse 39,95"))
    await run()
    sweep.mockRejectedValueOnce("no error object")
    await run()
    expect(logger.warn.mock.calls).toEqual([
      ["validation_expiry.sweep_failed", { error: "TypeError" }],
      ["validation_expiry.sweep_failed", { error: "unknown" }],
    ])

    sweep.mockResolvedValue({ counts: { checked: 0 }, next: null })
    await run()
    expect(after()).toBe("splink_9")
    await run()
    expect(after()).toBeNull()
    // Nothing checked, nothing to say.
    expect(logger.info).toHaveBeenCalledTimes(1)
  })
})
