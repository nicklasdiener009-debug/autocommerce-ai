import { RecordingExceptionPort } from "../../../lib/ops/exception-port"
import {
  EXCEPTION_KINDS,
  RESOLUTION_NOTE_CODES,
  OpsExceptionError,
  checkActor,
  checkEvidence,
  checkNoteCode,
  checkOpenInput,
  escalatedSeverity,
  requireAdmin,
} from "../rules"

const base = {
  kind: "reconciliation_discrepancy" as const,
  severity: "high" as const,
  store_id: "sc_a",
  order_id: "order_1",
  subject_type: "reconciliation_discrepancy",
  subject_id: "recdis_1",
  dedupe_key: "recon-v1:sc_a:order_1:capture_ref_mismatch:capture",
  reason_code: "capture_ref_mismatch",
  evidence: {
    run_id: "recrun_1",
    expected_minor: 100,
    occurred_at: "2026-12-01T00:00:00Z",
  },
  responsible_role: "finance",
  recommended_action: "review_ledger_against_medusa",
  retry_eligible: false,
  approval_required: false,
}
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as OpsExceptionError).code
  }
  return "no_error"
}

describe("ops exception rules", () => {
  it("normalises a valid input with the default max_attempts", () => {
    expect(checkOpenInput(base)).toMatchObject({
      max_attempts: 3,
      order_id: "order_1",
    })
    expect(
      checkOpenInput({ ...base, order_id: undefined, max_attempts: 5 })
    ).toMatchObject({ order_id: null, max_attempts: 5 })
  })
  it.each([
    [{ kind: "nope" }],
    [{ severity: "urgent" }],
    [{ store_id: "" }],
    [{ order_id: "bad id" }],
    [{ subject_type: "Bad" }],
    [{ subject_id: "" }],
    [{ dedupe_key: "" }],
    [{ dedupe_key: "has space" }],
    [{ reason_code: "" }],
    [{ responsible_role: 1 }],
    [{ recommended_action: "X" }],
    [{ retry_eligible: "yes" }],
    [{ approval_required: null }],
    [{ max_attempts: 0 }],
    [{ max_attempts: 11 }],
    [{ max_attempts: 1.5 }],
    [{ evidence: [] }],
    [{ evidence: null }],
    [{ evidence: { blob: "x".repeat(9000) } }],
  ])("refuses %p", (over) => {
    expect(code(() => checkOpenInput({ ...base, ...over } as never))).toBe(
      "invalid_request"
    )
  })
  it("refuses a missing input", () => {
    expect(code(() => checkOpenInput(null as never))).toBe("invalid_request")
  })
  it("refuses personal data in evidence", () => {
    expect(code(() => checkEvidence({ customer_email: "x" }))).toBe(
      "evidence_personal_data"
    )
    expect(code(() => checkEvidence({ note: "write to a@b.example" }))).toBe(
      "evidence_personal_data"
    )
    expect(checkEvidence({ tracking_number: "1Z999", ref: "re_1" })).toEqual({
      tracking_number: "1Z999",
      ref: "re_1",
    })
  })
  it("actors and notes", () => {
    expect(checkActor({ type: "system", id: "job_x" })).toEqual({
      type: "system",
      id: "job_x",
    })
    expect(code(() => checkActor(undefined))).toBe("invalid_request")
    expect(code(() => checkActor({ type: "robot", id: "x" }))).toBe(
      "invalid_request"
    )
    expect(code(() => requireAdmin({ type: "agent", id: "a" }))).toBe(
      "forbidden"
    )
    expect(requireAdmin({ type: "admin", id: "user_1" }).id).toBe("user_1")
    expect(checkNoteCode("investigated")).toBe("investigated")
    expect(code(() => checkNoteCode("free text"))).toBe("invalid_request")
  })
  it("escalation raises one step and stops at critical", () => {
    expect(
      ["low", "medium", "high", "critical"].map((s) =>
        escalatedSeverity(s as never)
      )
    ).toEqual(["medium", "high", "critical", "critical"])
  })
  it("covers every kind of the port and the recording double dedupes", async () => {
    expect(EXCEPTION_KINDS).toContain("budget_overrun")
    expect(EXCEPTION_KINDS).toContain("operating_cycle_failed")
    expect(RESOLUTION_NOTE_CODES).not.toContain("waiting_on_supplier")
    const port = new RecordingExceptionPort()
    expect(await port.open(base)).toEqual({ id: "exc_1", created: true })
    expect(await port.open(base)).toEqual({ id: "exc_1", created: false })
  })
})
