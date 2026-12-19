import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { assertNotSelfApproved } from "../flows"

/**
 * B168-04b (lead DEC, IR-W2-210 H1): a refund the owner requested and then
 * self-confirmed (cooling-off plus step-up, reason `self_confirmed`) may run;
 * a one-click self-approval stays refused.
 */
const containerWith = (approval: Record<string, unknown>) =>
  ({
    resolve: (k: string) =>
      k === GOVERNANCE_PORT_KEY
        ? { getApproval: jest.fn().mockResolvedValue(approval) }
        : undefined,
  }) as never
const input = {
  approval_id: "gapr_1",
  store_id: "sc_A",
  requested_by_id: "user_owner",
}

describe("assertNotSelfApproved with self-confirm", () => {
  it("refuses a one-click self-approval", async () => {
    await expect(
      assertNotSelfApproved(
        containerWith({
          decided_by: "user_owner",
          actor_id: "user_owner",
          decision_reason_code: "within_policy",
        }),
        input
      )
    ).rejects.toMatchObject({ code: "self_approval", status: 403 })
  })

  it("lets a self-confirmed approval of the owner's own request through", async () => {
    await expect(
      assertNotSelfApproved(
        containerWith({
          decided_by: "user_owner",
          actor_id: "user_owner",
          decision_reason_code: "self_confirmed",
        }),
        input
      )
    ).resolves.toBeUndefined()
  })

  it("does not accept the marker when the approval was requested by someone else", async () => {
    await expect(
      assertNotSelfApproved(
        containerWith({
          decided_by: "user_owner",
          actor_id: "agent_refunds",
          decision_reason_code: "self_confirmed",
        }),
        input
      )
    ).rejects.toMatchObject({ code: "self_approval", status: 403 })
  })
})
