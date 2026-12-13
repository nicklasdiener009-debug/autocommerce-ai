import {
  RECOVERY_GRACE_SECONDS,
  RECOVERY_WINDOW_SECONDS,
  recoverMissedConfirmations,
  type RecoveryDeps,
} from "../recovery"
import { ORDER_CONFIRMATION } from "../templates"

/**
 * B140-05 gap G2: the order confirmation row was written only by the
 * `order.placed` subscriber. A crash between the order commit and the event
 * delivery (or a lost event) left no dispatch row, so the customer never got
 * the mail and the retry job had nothing to retry.
 */
function fake(paid: string[], existing: string[]) {
  const rows = new Set(existing)
  const ensured: string[] = []
  const warns: string[] = []
  const windows: { since: Date; until: Date }[] = []
  const deps: RecoveryDeps = {
    listPaidOrderIds: async (since, until) => {
      windows.push({ since, until })
      return paid
    },
    existingSubjects: async (template, ids) => {
      expect(template).toBe(ORDER_CONFIRMATION)
      return new Set(ids.filter((i) => rows.has(i)))
    },
    ensureDispatch: async (template, id) => {
      expect(template).toBe(ORDER_CONFIRMATION)
      const created = !rows.has(id)
      rows.add(id)
      ensured.push(id)
      return { id: `d_${id}`, created }
    },
    logger: { warn: (m) => warns.push(m), error: () => {} },
    now: () => Date.parse("2026-12-13T10:00:00Z"),
  }
  return { deps, ensured, warns, windows }
}

describe("order confirmation recovery (B140-05 G2)", () => {
  it("writes the missing dispatch row for a paid order whose event was lost", async () => {
    const f = fake(["order_1", "order_2"], ["order_1"])
    expect(await recoverMissedConfirmations(f.deps)).toBe(1)
    expect(f.ensured).toEqual(["order_2"])
    expect(f.warns.join("\n")).toContain("notification.recovered_missing")
    expect(f.warns.join("\n")).toContain("order_2")
  })
  it("is idempotent: a second run finds the row and writes nothing", async () => {
    const f = fake(["order_2"], [])
    await recoverMissedConfirmations(f.deps)
    expect(await recoverMissedConfirmations(f.deps)).toBe(0)
    expect(f.ensured).toEqual(["order_2"])
  })
  it("leaves a grace period for the subscriber and a bounded look-back", async () => {
    const f = fake([], [])
    await recoverMissedConfirmations(f.deps)
    const now = Date.parse("2026-12-13T10:00:00Z")
    expect(f.windows[0].until.getTime()).toBe(
      now - RECOVERY_GRACE_SECONDS * 1000
    )
    expect(f.windows[0].since.getTime()).toBe(
      now - RECOVERY_WINDOW_SECONDS * 1000
    )
  })
  it("a race with the subscriber (row created meanwhile) is not counted", async () => {
    const f = fake(["order_3"], [])
    f.deps.ensureDispatch = async () => ({ id: "d", created: false })
    expect(await recoverMissedConfirmations(f.deps)).toBe(0)
  })
  it("never throws: a store failure is logged and the run ends", async () => {
    const errors: string[] = []
    const f = fake(["order_4"], [])
    f.deps.logger.error = (m) => errors.push(m)
    f.deps.existingSubjects = async () => {
      throw new Error("db down")
    }
    await expect(recoverMissedConfirmations(f.deps)).resolves.toBe(0)
    expect(errors.join("\n")).toContain("notification.recovery_failed")
  })
})
