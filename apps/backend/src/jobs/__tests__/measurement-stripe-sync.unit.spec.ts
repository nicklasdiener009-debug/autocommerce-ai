const run = jest.fn()
jest.mock("../../lib/analytics/stripe", () => ({
  runStripeSync: (...a: unknown[]) => run(...a),
}))

import measurementStripeSync, { config } from "../measurement-stripe-sync"
import script from "../../scripts/measurement-stripe-sync"

/** The daily job and the manual script (AG-008-04). */
describe("measurement-stripe-sync job", () => {
  beforeEach(() => run.mockReset())

  it("runs daily under its own name", () => {
    expect(config).toEqual({
      name: "ac-measurement-stripe-sync",
      schedule: "30 3 * * *",
    })
  })

  it("job and script run the same sync with the container", async () => {
    const container = { resolve: jest.fn() } as any
    await measurementStripeSync(container)
    await script({ container } as any)
    expect(run.mock.calls).toEqual([[container], [container]])
  })
})
