const reconcileRefundsSweep = jest.fn()
jest.mock("../../workflows/post-purchase/flows", () => ({
  reconcileRefundsSweep: (...a: unknown[]) => reconcileRefundsSweep(...a),
}))

import refundReconcileSweep, { config } from "../refund-reconcile-sweep"

describe("refund reconcile sweep job (AG-009-05)", () => {
  it("keeps its name and schedule", () => {
    expect(config).toEqual({
      name: "ac-refund-reconcile-sweep",
      schedule: "*/5 * * * *",
    })
  })

  it("delegates to the post-purchase sweep with the container", async () => {
    const container = { resolve: jest.fn() } as any
    reconcileRefundsSweep.mockResolvedValueOnce(undefined)
    await refundReconcileSweep(container)
    expect(reconcileRefundsSweep).toHaveBeenCalledWith(container)
  })
})
