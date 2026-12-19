import fc from "fast-check"
import {
  InvalidTransitionError,
  ORDER_OPS,
  ORDER_OPS_STATUSES,
  REFUND_REQUEST,
  REFUND_STATUSES,
  RETURN_REQUEST,
  RETURN_STATUSES,
  SHIPMENT,
  SHIPMENT_STATUSES,
  SUPPLIER_ORDER,
  SUPPLIER_ORDER_STATUSES,
  type Machine,
} from ".."

type Pairs = [string, string][]
const chain = (...s: string[]): Pairs => s.slice(1).map((t, i) => [s[i], t])
const fan = (from: string, ...to: string[]): Pairs => to.map((t) => [from, t])
const table = (m: Machine<any>): Pairs =>
  Object.entries(m.transitions).flatMap(([f, ts]) =>
    (ts as string[]).map((t): [string, string] => [f, t])
  )

const ORDER_CHAIN = chain(
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "fulfilled",
  "completed"
)
const ORDER_CANCELLABLE = [
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "risk_review",
  "awaiting_approval",
  "blocked_by_policy",
]
const ORDER_NON_TERMINAL = ORDER_OPS_STATUSES.filter(
  (s) => s !== "completed" && s !== "cancelled"
)

const MACHINES: Machine<any>[] = [
  ORDER_OPS,
  SUPPLIER_ORDER,
  SHIPMENT,
  RETURN_REQUEST,
  REFUND_REQUEST,
]

describe("listed transitions", () => {
  const allowed: Record<string, Pairs> = {
    order_ops: [
      ...ORDER_CHAIN,
      ...fan("payment_verified", "risk_review"),
      ...fan("risk_review", "eligibility_pending", "cancellation_requested"),
      ...fan(
        "ready_for_routing",
        "awaiting_approval",
        "blocked_by_policy",
        "in_fulfilment"
      ),
      ...fan(
        "awaiting_approval",
        "routed",
        "ready_for_routing",
        "manual_intervention"
      ),
      ...fan("routed", "blocked_by_policy"),
      ...fan("blocked_by_policy", "ready_for_routing", "routed"),
      ...ORDER_CANCELLABLE.flatMap((s) => fan(s, "cancellation_requested")),
      ...fan("cancellation_requested", "cancelled", ...ORDER_CANCELLABLE),
      ...ORDER_NON_TERMINAL.filter((s) => s !== "manual_intervention").flatMap(
        (s) => fan(s, "manual_intervention")
      ),
      ...fan(
        "manual_intervention",
        ...ORDER_NON_TERMINAL.filter((s) => s !== "manual_intervention")
      ),
    ],
    supplier_order: [
      ...fan(
        "draft",
        "awaiting_approval",
        "submission_pending",
        "blocked_by_policy"
      ),
      ...fan("awaiting_approval", "submission_pending", "draft", "cancelled"),
      ...fan("blocked_by_policy", "draft"),
      ...fan(
        "submission_pending",
        "accepted",
        "rejected",
        "submission_uncertain",
        "submission_pending",
        "blocked_by_policy",
        "awaiting_approval",
        "manual_intervention"
      ),
      ...fan(
        "submission_uncertain",
        "accepted",
        "rejected",
        "manual_intervention"
      ),
      ...chain(
        "accepted",
        "processing",
        "partially_shipped",
        "shipped",
        "delivered"
      ),
      ...fan("accepted", "shipped"),
      ...fan("processing", "shipped"),
      ...["processing", "partially_shipped", "shipped"].flatMap((s) =>
        fan(s, "manual_intervention")
      ),
      ...[
        "draft",
        "awaiting_approval",
        "blocked_by_policy",
        "submission_uncertain",
        "accepted",
        "processing",
      ].flatMap((s) =>
        fan(s, "cancellation_requested").concat(
          fan("cancellation_requested", s)
        )
      ),
      ...fan("cancellation_requested", "cancelled"),
      ...fan(
        "manual_intervention",
        "accepted",
        "rejected",
        "cancelled",
        "processing",
        "shipped",
        "delivered"
      ),
    ],
    shipment: [
      ...chain("pending", "in_transit", "out_for_delivery", "delivered"),
      ...["pending", "in_transit", "out_for_delivery"].flatMap((s) =>
        fan(s, "exception", "lost", "returned_to_sender")
      ),
      ...fan(
        "exception",
        "in_transit",
        "out_for_delivery",
        "delivered",
        "lost",
        "returned_to_sender"
      ),
    ],
    return_request: [
      ...fan("requested", "under_review"),
      ...fan("under_review", "authorised", "rejected", "escalated"),
      ...chain("authorised", "in_transit", "received", "closed"),
      ...fan("authorised", "cancelled"),
      ...fan("escalated", "authorised", "rejected"),
    ],
    refund_request: [
      ...chain(
        "requested",
        "awaiting_approval",
        "approved",
        "submitted",
        "succeeded"
      ),
      ...fan("submitted", "failed"),
      ...fan("requested", "cancelled"),
      ...fan("awaiting_approval", "cancelled"),
      ...fan("failed", "approved", "cancelled", "succeeded"),
      // B167-02: Stripe failed the refund after it had succeeded.
      ...fan("succeeded", "failed"),
    ],
  }

  for (const m of MACHINES) {
    it(`${m.name}: the table is exactly the listed transitions`, () => {
      const key = (p: [string, string]) => p.join(">")
      expect(new Set(table(m).map(key))).toEqual(
        new Set(allowed[m.name].map(key))
      )
      expect(table(m).length).toBe(new Set(table(m).map(key)).size)
    })
  }

  it("every listed transition passes when the recorded state is supplied", () => {
    for (const m of MACHINES) {
      for (const [f, t] of allowed[m.name]) {
        expect(m.canTransition(f, t)).toBe(true)
        expect(() => m.assertTransition(f, t, { recorded: t })).not.toThrow()
      }
    }
  })
})

describe("forbidden transitions", () => {
  const forbidden: [Machine<any>, string, string][] = [
    [ORDER_OPS, "in_fulfilment", "fulfilled"],
    [ORDER_OPS, "received", "routed"],
    [ORDER_OPS, "fulfilled", "cancellation_requested"],
    [ORDER_OPS, "completed", "received"],
    [ORDER_OPS, "cancelled", "received"],
    [ORDER_OPS, "risk_review", "routed"],
    [ORDER_OPS, "manual_intervention", "manual_intervention"],
    [SUPPLIER_ORDER, "submission_uncertain", "submission_pending"],
    [SUPPLIER_ORDER, "delivered", "shipped"],
    [SUPPLIER_ORDER, "draft", "accepted"],
    [SUPPLIER_ORDER, "submission_pending", "cancellation_requested"],
    [SUPPLIER_ORDER, "partially_shipped", "delivered"],
    [SHIPMENT, "delivered", "exception"],
    [SHIPMENT, "pending", "delivered"],
    [SHIPMENT, "exception", "exception"],
    [RETURN_REQUEST, "requested", "authorised"],
    [RETURN_REQUEST, "closed", "requested"],
    [RETURN_REQUEST, "received", "cancelled"],
    [REFUND_REQUEST, "submitted", "submitted"],
    [REFUND_REQUEST, "requested", "approved"],
    [REFUND_REQUEST, "succeeded", "approved"],
    [REFUND_REQUEST, "failed", "submitted"],
  ]
  it.each(forbidden)("%#: rejects %s", (m, f, t) => {
    expect(m.canTransition(f, t)).toBe(false)
    expect(() => m.assertTransition(f, t, { recorded: t })).toThrow(
      InvalidTransitionError
    )
  })

  it("throws a 409 invalid_transition error", () => {
    try {
      SHIPMENT.assertTransition("delivered", "pending")
      throw new Error("expected throw")
    } catch (e) {
      expect(e).toBeInstanceOf(InvalidTransitionError)
      expect(e).toMatchObject({ code: "invalid_transition", status: 409 })
      expect((e as Error).message).toContain("shipment delivered -> pending")
    }
  })

  it("rejects unknown states", () => {
    expect((SHIPMENT as Machine<string>).canTransition("nope", "pending")).toBe(
      false
    )
    expect((SHIPMENT as Machine<string>).canTransition("pending", "nope")).toBe(
      false
    )
    expect(() =>
      (SHIPMENT as Machine<string>).assertTransition("pending", "nope")
    ).toThrow(InvalidTransitionError)
    expect(() =>
      (SHIPMENT as Machine<string>).assertTransition("nope", "pending")
    ).toThrow(InvalidTransitionError)
  })
})

describe("resumable states", () => {
  it("needs the recorded state to go back", () => {
    expect(() =>
      ORDER_OPS.assertTransition("blocked_by_policy", "routed")
    ).toThrow(InvalidTransitionError)
    expect(() =>
      ORDER_OPS.assertTransition("blocked_by_policy", "routed", {
        recorded: null,
      })
    ).toThrow(InvalidTransitionError)
    expect(() =>
      ORDER_OPS.assertTransition("blocked_by_policy", "routed", {
        recorded: "ready_for_routing",
      })
    ).toThrow(InvalidTransitionError)
    expect(() =>
      ORDER_OPS.assertTransition("blocked_by_policy", "routed", {
        recorded: "routed",
      })
    ).not.toThrow()
    expect(() =>
      ORDER_OPS.assertTransition("manual_intervention", "fulfilled")
    ).toThrow(InvalidTransitionError)
    expect(() =>
      ORDER_OPS.assertTransition("manual_intervention", "fulfilled", {
        recorded: "fulfilled",
      })
    ).not.toThrow()
    expect(() =>
      SUPPLIER_ORDER.assertTransition("cancellation_requested", "accepted")
    ).toThrow(InvalidTransitionError)
    expect(() =>
      SUPPLIER_ORDER.assertTransition("cancellation_requested", "accepted", {
        recorded: "accepted",
      })
    ).not.toThrow()
  })

  it("forward exits need no recorded state", () => {
    expect(() =>
      ORDER_OPS.assertTransition("cancellation_requested", "cancelled")
    ).not.toThrow()
    expect(() =>
      ORDER_OPS.assertTransition(
        "cancellation_requested",
        "manual_intervention"
      )
    ).not.toThrow()
    expect(() =>
      ORDER_OPS.assertTransition("blocked_by_policy", "cancellation_requested")
    ).not.toThrow()
    expect(() =>
      SUPPLIER_ORDER.assertTransition("cancellation_requested", "cancelled")
    ).not.toThrow()
  })

  it("the recorded state cannot unlock a pair outside the table", () => {
    expect(() =>
      ORDER_OPS.assertTransition("cancellation_requested", "fulfilled", {
        recorded: "fulfilled",
      })
    ).toThrow(InvalidTransitionError)
    expect(() =>
      SUPPLIER_ORDER.assertTransition("cancellation_requested", "shipped", {
        recorded: "shipped",
      })
    ).toThrow(InvalidTransitionError)
  })

  it("non-resumable supplier manual_intervention needs no recorded state", () => {
    expect(SUPPLIER_ORDER.resumable.manual_intervention).toBeUndefined()
    expect(() =>
      SUPPLIER_ORDER.assertTransition("manual_intervention", "shipped")
    ).not.toThrow()
  })
})

describe("requiresAdmin", () => {
  it("flags admin-only transitions", () => {
    expect(ORDER_OPS.requiresAdmin("manual_intervention", "routed")).toBe(true)
    expect(ORDER_OPS.requiresAdmin("blocked_by_policy", "routed")).toBe(true)
    expect(
      ORDER_OPS.requiresAdmin("blocked_by_policy", "ready_for_routing")
    ).toBe(true)
    expect(
      ORDER_OPS.requiresAdmin("blocked_by_policy", "cancellation_requested")
    ).toBe(false)
    expect(ORDER_OPS.requiresAdmin("routed", "blocked_by_policy")).toBe(false)
    expect(SUPPLIER_ORDER.requiresAdmin("blocked_by_policy", "draft")).toBe(
      true
    )
    expect(
      SUPPLIER_ORDER.requiresAdmin("manual_intervention", "accepted")
    ).toBe(true)
    expect(SUPPLIER_ORDER.requiresAdmin("draft", "blocked_by_policy")).toBe(
      false
    )
    expect(REFUND_REQUEST.requiresAdmin("failed", "approved")).toBe(true)
    expect(REFUND_REQUEST.requiresAdmin("awaiting_approval", "approved")).toBe(
      false
    )
    expect(SHIPMENT.requiresAdmin("pending", "in_transit")).toBe(false)
  })
})

describe("machine invariants", () => {
  it.each(MACHINES.map((m) => [m.name, m] as const))(
    "%s is well formed",
    (_n, m) => {
      expect(new Set(m.states).size).toBe(m.states.length)
      expect(Object.keys(m.transitions).sort()).toEqual([...m.states].sort())
      for (const [f, t] of table(m)) {
        expect(m.states).toContain(f)
        expect(m.states).toContain(t)
      }
      for (const t of m.terminal) {
        expect(m.states).toContain(t)
        expect(m.transitions[t]).toEqual([])
      }
      for (const s of m.states) {
        if (m.transitions[s].length === 0) expect(m.terminal).toContain(s)
      }
      for (const [s, forward] of Object.entries(m.resumable)) {
        expect(m.states).toContain(s)
        for (const f of forward as string[])
          expect(m.transitions[s as never]).toContain(f)
      }
    }
  )

  it("exports status tuples matching the machines", () => {
    expect(ORDER_OPS.states).toBe(ORDER_OPS_STATUSES)
    expect(SUPPLIER_ORDER.states).toBe(SUPPLIER_ORDER_STATUSES)
    expect(SHIPMENT.states).toBe(SHIPMENT_STATUSES)
    expect(RETURN_REQUEST.states).toBe(RETURN_STATUSES)
    expect(REFUND_REQUEST.states).toBe(REFUND_STATUSES)
  })
})

describe("property: random transition attempts", () => {
  const initial: Record<string, string> = {
    order_ops: "received",
    supplier_order: "draft",
    shipment: "pending",
    return_request: "requested",
    refund_request: "requested",
  }
  it("never leaves the state set and only moves along the table", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...MACHINES),
        fc.array(fc.tuple(fc.nat(30), fc.boolean()), { maxLength: 60 }),
        (m, picks) => {
          let current = initial[m.name]
          const stack: string[] = []
          const reached = new Set([current])
          for (const [i, useRecorded] of picks) {
            const to = m.states[i % m.states.length]
            const recorded = useRecorded
              ? (stack[stack.length - 1] ?? null)
              : null
            try {
              m.assertTransition(current, to, { recorded })
            } catch (e) {
              expect(e).toBeInstanceOf(InvalidTransitionError)
              continue
            }
            expect(m.canTransition(current, to)).toBe(true)
            expect(m.terminal).not.toContain(current)
            stack.push(current)
            current = to
            reached.add(current)
            expect(m.states).toContain(current)
          }
          // every reached state is reachable from the initial state per the table
          const seen = new Set([initial[m.name]])
          const queue = [initial[m.name]]
          while (queue.length) {
            for (const n of m.transitions[queue.shift() as never] as string[]) {
              if (!seen.has(n)) {
                seen.add(n)
                queue.push(n)
              }
            }
          }
          for (const r of reached) expect(seen.has(r)).toBe(true)
        }
      )
    )
  })

  it("every state is reachable from the initial state", () => {
    for (const m of MACHINES) {
      const seen = new Set([initial[m.name]])
      const queue = [initial[m.name]]
      while (queue.length) {
        for (const n of m.transitions[queue.shift() as never] as string[]) {
          if (!seen.has(n)) {
            seen.add(n)
            queue.push(n)
          }
        }
      }
      expect([...seen].sort()).toEqual([...m.states].sort())
    }
  })
})
