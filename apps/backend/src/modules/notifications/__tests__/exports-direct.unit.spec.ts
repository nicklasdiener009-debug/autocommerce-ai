import { idempotencyKey } from "../dispatch"
import { mailError } from "../providers/email/service"
import { renderOpsAlert } from "../templates"
import * as container from "../container"
import * as customer from "../customer-container"

describe("exported helpers called directly", () => {
  it("idempotencyKey is one key per template, subject and attempt", () => {
    expect(idempotencyKey("order-confirmation", "order_1", 2)).toBe(
      "order-confirmation:order_1:2"
    )
    expect(idempotencyKey("t", "s", 1)).not.toBe(idempotencyKey("t", "s", 2))
  })
  it("mailError carries only the ac-mail code in its message", () => {
    const e = mailError("smtp_5xx")
    expect(e).toBeInstanceOf(Error)
    expect(e.message).toBe("ac-mail:smtp_5xx")
  })
  it("renderOpsAlert renders subject and text from the alert data", () => {
    const r = renderOpsAlert(
      { summary: "s", kind: "firing", rule: "r", severity: "SEV1" },
      { envLabel: "TEST", supportContact: "x" }
    )
    expect(r.subject).toBe("[TEST] Alert SEV1: r")
    expect(r.text.split("\n")[0]).toBe("s")
  })
  it("the container entry point re-exports the customer-mail API unchanged", () => {
    for (const name of [
      "AC_PRIVACY_COMPLETED",
      "AC_REFUND_SUCCEEDED",
      "AC_RETURN_STATE_CHANGED",
      "emitCustomerEvent",
      "returnTemplateFor",
      "scopedSubject",
      "sendNewsletterConfirm",
    ] as const) {
      expect((container as any)[name]).toBeDefined()
      expect((container as any)[name]).toBe((customer as any)[name])
    }
  })
})
