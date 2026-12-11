import fc from "fast-check"
import { LifecycleError } from "../errors"
import {
  MAX_STATE,
  approvalValid,
  approvalExpiryAllowed,
  APPROVAL_NOTE_CODES,
  MAX_APPROVAL_DURATION_MS,
  isApprovalNoteCode,
  type ApprovalBinding,
  checkTransition,
  effectiveDecision,
  type ApprovalDecision,
  type LifecycleState,
} from "../rules"

const code = (fn: () => void): string | null => {
  try {
    fn()
    return null
  } catch (e) {
    expect(e).toBeInstanceOf(LifecycleError)
    return (e as LifecycleError).code
  }
}
const s = (n: number) => n as LifecycleState

describe("checkTransition (product-lifecycle.md 2 and 5.1)", () => {
  it("allows the first event null -> 1 only", () => {
    expect(code(() => checkTransition(null, null, s(1)))).toBeNull()
    expect(code(() => checkTransition(null, null, s(2)))).toBe("gate_not_met")
  })

  it("allows exactly one step forward", () => {
    expect(code(() => checkTransition(s(2), s(2), s(3)))).toBeNull()
    expect(code(() => checkTransition(s(2), s(2), s(4)))).toBe("gate_not_met")
    expect(code(() => checkTransition(s(1), s(1), s(8)))).toBe("gate_not_met")
  })

  it("allows any back move", () => {
    expect(code(() => checkTransition(s(5), s(5), s(3)))).toBeNull()
    expect(code(() => checkTransition(s(7), s(7), s(6)))).toBeNull()
    expect(code(() => checkTransition(s(8), s(8), s(1)))).toBeNull()
  })

  it("refuses a from that is not the current state (409)", () => {
    expect(code(() => checkTransition(s(3), s(2), s(3)))).toBe("gate_not_met")
    expect(code(() => checkTransition(null, s(1), s(2)))).toBe("gate_not_met")
    expect(code(() => checkTransition(s(1), null, s(1)))).toBe("gate_not_met")
    try {
      checkTransition(s(3), s(2), s(3))
    } catch (e) {
      expect((e as LifecycleError).status).toBe(409)
    }
  })

  it("refuses non-states and no-op moves (400)", () => {
    expect(code(() => checkTransition(s(2), s(2), s(2)))).toBe(
      "invalid_transition"
    )
    expect(code(() => checkTransition(null, null, s(0)))).toBe(
      "invalid_transition"
    )
    expect(code(() => checkTransition(null, null, s(9)))).toBe(
      "invalid_transition"
    )
    expect(code(() => checkTransition(s(2), s(2.5), s(3)))).toBe(
      "invalid_transition"
    )
  })

  // Biased toward from = current (review AG8-52) so chains get deep; the
  // other attempts use any state or a non-state.
  const attemptArb = fc.record({
    useCurrent: fc.integer({ min: 0, max: 9 }).map((n) => n < 8),
    from: fc.oneof(fc.constant(null), fc.integer({ min: -1, max: 10 })),
    // "next" = current + 1 (a valid forward step), else any value.
    to: fc.oneof(
      { arbitrary: fc.constant("next" as const), weight: 3 },
      { arbitrary: fc.integer({ min: -1, max: 10 }), weight: 2 }
    ),
  })
  type Attempt = {
    useCurrent: boolean
    from: number | null
    to: number | "next"
  }

  // Replays one sequence of attempts against checkTransition, asserts the
  // gate invariants on every accepted move and returns the highest state.
  const replay = (attempts: Attempt[]): number => {
    let current: LifecycleState | null = null
    let highest = 0
    const visited = new Set<number>()
    for (const a of attempts) {
      const from = (a.useCurrent ? current : a.from) as LifecycleState | null
      const to = (a.to === "next" ? (current ?? 0) + 1 : a.to) as LifecycleState
      let ok = true
      try {
        checkTransition(current, from, to)
      } catch (e) {
        if (!(e instanceof LifecycleError)) throw e
        ok = false
      }
      if (!ok) continue
      // Accepted: from was the current state, to is a real state. Plain
      // throws rather than expect() per step keep 1000 runs of up to 80
      // attempts fast; any violation still fails the property.
      const fail = (rule: string) => {
        throw new Error(
          `gate skipped (${rule}): current ${current}, from ${from}, to ${to}, highest ${highest}`
        )
      }
      if (from !== current) fail("from is not current")
      if (!(to >= 1 && to <= MAX_STATE)) fail("to is not a state")
      // A forward move is exactly one step.
      if (to > (from ?? 0) + 1) fail("forward move of more than one step")
      // The highest state reached grows by <= 1, and every state below it
      // was visited first.
      if (to > highest + 1) fail("highest grew by more than one")
      highest = Math.max(highest, to)
      visited.add(to)
      for (let k = 1; k <= highest; k++)
        if (!visited.has(k)) fail(`state ${k} never visited`)
      current = to
    }
    return highest
  }

  // A chain that walks null -> 1 -> ... -> MAX_STATE, so the deepest gates
  // are always exercised, whatever the random runs reach.
  const fullChain: Attempt[] = Array.from({ length: MAX_STATE }, () => ({
    useCurrent: true,
    from: null,
    to: "next" as const,
  }))

  // size "medium" lets arrays use their 80-attempt budget. With the default
  // size ("small", at most about 10 attempts) only ~0.7% of runs reached
  // state 8, and about 1 seed in 700 never did in 1000 runs (seed 6 did not),
  // which made the depth check below flaky. With "medium" about two thirds of
  // runs reach state 8.
  const sequencesArb = fc.array(attemptArb, { maxLength: 80, size: "medium" })

  const assertNeverSkips = (params: fc.Parameters<[Attempt[]]>) => {
    let deepest = 0
    fc.assert(
      fc.property(sequencesArb, (attempts) => {
        deepest = Math.max(deepest, replay(attempts))
      }),
      params
    )
    return deepest
  }

  it("property: random event sequences never skip a gate", () => {
    const deepest = assertNeverSkips({ numRuns: 1000, examples: [[fullChain]] })
    // The run does reach the last state.
    expect(deepest).toBe(MAX_STATE)
  })

  it("regression: seeds that never reached state 8 before the size fix", () => {
    // Seed 6 failed on dc84afe with "expected 8, received 7"; 1102 and 1202
    // also stayed below state 8 with the old generator. Random runs only
    // (no fixed example), so this checks the generator itself gets deep.
    for (const seed of [6, 1102, 1202]) {
      expect(assertNeverSkips({ numRuns: 1000, seed })).toBe(MAX_STATE)
    }
  })

  it("replays the full chain and refuses a skip at the top", () => {
    expect(replay(fullChain)).toBe(MAX_STATE)
    // From 7, a jump back to 1 is allowed but 7 -> 8 must then wait for 2..7.
    expect(
      replay([
        ...fullChain.slice(0, 7),
        { useCurrent: true, from: null, to: 1 },
        { useCurrent: true, from: null, to: 8 },
      ])
    ).toBe(7)
  })

  it("property: from the current state, a forward move is accepted iff it is +1", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.integer({ min: 1, max: 8 })),
        fc.integer({ min: 1, max: 8 }),
        (cur, to) => {
          const c = cur as LifecycleState | null
          const accepted =
            code(() => checkTransition(c, c, to as LifecycleState)) === null
          const base = cur ?? 0
          expect(accepted).toBe(to === base + 1 || (to < base && to >= 1))
        }
      )
    )
  })
})

describe("approval expiry and hash (section 4)", () => {
  const now = new Date("2026-12-01T12:00:00Z")
  const binding: ApprovalBinding = {
    subject_type: "price",
    subject_id: "sku_1",
    store_id: "store_1",
  }
  const row = (decision: ApprovalDecision, expires: string, hash = "h1") => ({
    ...binding,
    decision,
    expires_at: expires,
    evidence_snapshot_hash: hash,
    consumed_at: null,
  })

  it("reads pending/approved past expires_at as expired, without editing", () => {
    const r = row("approved", "2026-12-01T11:59:59Z")
    expect(effectiveDecision(r, now)).toBe("expired")
    expect(r.decision).toBe("approved")
    expect(effectiveDecision(row("pending", "2026-12-01T12:00:00Z"), now)).toBe(
      "expired"
    )
    expect(effectiveDecision(row("pending", "2026-12-02T00:00:00Z"), now)).toBe(
      "pending"
    )
    expect(
      effectiveDecision(row("rejected", "2026-11-01T00:00:00Z"), now)
    ).toBe("rejected")
  })

  it("is valid only when approved, unexpired and for the current hash", () => {
    const future = "2026-12-02T00:00:00Z"
    expect(approvalValid(row("approved", future), binding, "h1", now)).toBe(
      true
    )
    expect(approvalValid(row("approved", future), binding, "h2", now)).toBe(
      false
    )
    expect(approvalValid(row("approved", future), binding, "", now)).toBe(false)
    expect(
      approvalValid(row("approved", "2026-12-01T11:00:00Z"), binding, "h1", now)
    ).toBe(false)
    expect(approvalValid(row("pending", future), binding, "h1", now)).toBe(
      false
    )
    expect(approvalValid(row("rejected", future), binding, "h1", now)).toBe(
      false
    )
    expect(approvalValid(row("expired", future), binding, "h1", now)).toBe(
      false
    )
    expect(approvalValid(null, binding, "h1", now)).toBe(false)
  })

  it("requires the exact subject and store binding and rejects consumed approvals", () => {
    const approval = row("approved", "2026-12-02T00:00:00Z")
    expect(approvalValid(approval, binding, "h1", now)).toBe(true)
    expect(
      approvalValid(approval, { ...binding, subject_id: "sku_2" }, "h1", now)
    ).toBe(false)
    expect(
      approvalValid(approval, { ...binding, subject_type: "policy" }, "h1", now)
    ).toBe(false)
    expect(
      approvalValid(approval, { ...binding, store_id: null }, "h1", now)
    ).toBe(false)
    const noStoreApproval = { ...approval, store_id: null }
    expect(
      approvalValid(noStoreApproval, { ...binding, store_id: null }, "h1", now)
    ).toBe(true)
    expect(approvalValid(noStoreApproval, binding, "h1", now)).toBe(false)
    expect(
      approvalValid({ ...approval, consumed_at: now }, binding, "h1", now)
    ).toBe(false)
  })

  it("accepts approvals expiring at or just under 30 days, but not after", () => {
    const exactlyThirtyDays = new Date(now.getTime() + MAX_APPROVAL_DURATION_MS)
    const justUnderThirtyDays = new Date(
      now.getTime() + MAX_APPROVAL_DURATION_MS - 1
    )
    const justOverThirtyDays = new Date(
      now.getTime() + MAX_APPROVAL_DURATION_MS + 1
    )
    expect(approvalExpiryAllowed(exactlyThirtyDays, now)).toBe(true)
    expect(approvalExpiryAllowed(justUnderThirtyDays, now)).toBe(true)
    expect(approvalExpiryAllowed(justOverThirtyDays, now)).toBe(false)
    expect(approvalExpiryAllowed(now, now)).toBe(false)
    expect(approvalExpiryAllowed(new Date(Number.NaN), now)).toBe(false)
  })

  it("accepts only fixed non-PII approval note codes", () => {
    for (const note of APPROVAL_NOTE_CODES)
      expect(isApprovalNoteCode(note)).toBe(true)

    for (const note of [
      "Jane Doe",
      "Jan de Vries",
      "Alice",
      "M. Jansen",
      "Reviewed by Jane Doe",
      "123 Main Street",
      "Contact: jane@example.test",
      "Phone: +1 (555) 123-4567",
      "address: 42 Example Road",
      "looks right",
    ])
      expect(isApprovalNoteCode(note)).toBe(false)
  })

  it("property: valid implies approved, unexpired and hash match", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ApprovalDecision>(
          "pending",
          "approved",
          "rejected",
          "expired"
        ),
        fc.integer({ min: -1e6, max: 1e6 }),
        fc.constantFrom("a", "b", ""),
        fc.constantFrom("a", "b", ""),
        (decision, offset, stored, current) => {
          const r = {
            ...binding,
            decision,
            expires_at: new Date(now.getTime() + offset),
            evidence_snapshot_hash: stored,
            consumed_at: null,
          }
          const valid = approvalValid(r, binding, current, now)
          expect(valid).toBe(
            decision === "approved" &&
              offset > 0 &&
              current !== "" &&
              stored === current
          )
        }
      )
    )
  })
})
