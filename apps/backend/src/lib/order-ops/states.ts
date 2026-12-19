/**
 * State machines of the commerce operations contract
 * (docs/architecture/commerce-operations.md section 4.1, frozen v1, as amended in contract v1.2.1).
 * Pure: no I/O. Every machine is a const transition table.
 */

export class InvalidTransitionError extends Error {
  readonly code = "invalid_transition"
  readonly status = 409
  constructor(machine: string, from: string, to: string) {
    super(`invalid_transition: ${machine} ${from} -> ${to}`)
    this.name = "InvalidTransitionError"
  }
}

export type Machine<S extends string> = {
  name: string
  states: readonly S[]
  transitions: Readonly<Record<S, readonly S[]>>
  terminal: readonly S[]
  /** States that may only be left back to the state recorded on entry, except their listed forward exits. */
  resumable: Readonly<Partial<Record<S, readonly S[]>>>
  /** Table only: ignores the recorded state. */
  canTransition(from: S, to: S): boolean
  assertTransition(from: S, to: S, ctx?: { recorded?: S | null }): void
  requiresAdmin(from: S, to: S): boolean
}

type Spec<S extends string> = {
  name: string
  states: readonly S[]
  transitions: Record<S, readonly S[]>
  terminal: readonly S[]
  resumable?: Partial<Record<S, readonly S[]>>
  admin?: (from: S, to: S) => boolean
}

function define<S extends string>(spec: Spec<S>): Machine<S> {
  const known = (s: string): s is S =>
    (spec.states as readonly string[]).includes(s)
  const resumable: Partial<Record<S, readonly S[]>> = spec.resumable ?? {}
  const canTransition = (from: S, to: S): boolean =>
    known(from) && known(to) && spec.transitions[from].includes(to)
  return {
    name: spec.name,
    states: spec.states,
    transitions: spec.transitions,
    terminal: spec.terminal,
    resumable,
    canTransition,
    assertTransition(from, to, ctx) {
      if (!canTransition(from, to)) {
        throw new InvalidTransitionError(spec.name, from, to)
      }
      const forward = resumable[from]
      if (forward && !forward.includes(to) && ctx?.recorded !== to) {
        throw new InvalidTransitionError(spec.name, from, to)
      }
    },
    requiresAdmin: (from, to) => spec.admin?.(from, to) ?? false,
  }
}

/** Every state `list` minus the given ones. */
const except = <S extends string>(list: readonly S[], ...out: S[]): S[] =>
  list.filter((s) => !out.includes(s))

// ---------------------------------------------------------------------------
// Order operations (section 4.1, "Order operations")
// ---------------------------------------------------------------------------

export const ORDER_OPS_STATUSES = [
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "fulfilled",
  "completed",
  "risk_review",
  "awaiting_approval",
  "blocked_by_policy",
  "cancellation_requested",
  "manual_intervention",
  "cancelled",
] as const
export type OrderOpsStatus = (typeof ORDER_OPS_STATUSES)[number]

const ORDER_NON_TERMINAL = except<OrderOpsStatus>(
  ORDER_OPS_STATUSES,
  "completed",
  "cancelled"
)
/** Non-terminal states before `fulfilled` (the prose: cancellation_requested "before fulfilled"). */
const ORDER_CANCELLABLE: OrderOpsStatus[] = [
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

/**
 * Interpretation: "back to the recorded state" is a table entry for every
 * state that can enter the side state; assertTransition additionally demands
 * ctx.recorded === to. blocked_by_policy and manual_intervention keep
 * cancellation_requested / manual_intervention as forward exits only where the
 * prose allows a cancellation or escalation from them. fulfilled is
 * non-terminal, so manual_intervention may be entered from it. in_fulfilment
 * does not go straight to fulfilled (not stated).
 * ready_for_routing -> in_fulfilment (B111-03, launch F-06): an order no
 * supplier order was ever created for, shipped by hand in Medusa (manual
 * fulfilment); the orchestration takes it only on that evidence.
 */
export const ORDER_OPS: Machine<OrderOpsStatus> = define<OrderOpsStatus>({
  name: "order_ops",
  states: ORDER_OPS_STATUSES,
  transitions: {
    received: [
      "payment_pending",
      "cancellation_requested",
      "manual_intervention",
    ],
    payment_pending: [
      "payment_verified",
      "cancellation_requested",
      "manual_intervention",
    ],
    payment_verified: [
      "eligibility_pending",
      "risk_review",
      "cancellation_requested",
      "manual_intervention",
    ],
    eligibility_pending: [
      "ready_for_routing",
      "cancellation_requested",
      "manual_intervention",
    ],
    ready_for_routing: [
      "routed",
      "in_fulfilment",
      "awaiting_approval",
      "blocked_by_policy",
      "cancellation_requested",
      "manual_intervention",
    ],
    routed: [
      "in_fulfilment",
      "blocked_by_policy",
      "cancellation_requested",
      "manual_intervention",
    ],
    in_fulfilment: [
      "partially_fulfilled",
      "cancellation_requested",
      "manual_intervention",
    ],
    partially_fulfilled: [
      "fulfilled",
      "cancellation_requested",
      "manual_intervention",
    ],
    fulfilled: ["completed", "manual_intervention"],
    completed: [],
    risk_review: [
      "eligibility_pending",
      "cancellation_requested",
      "manual_intervention",
    ],
    awaiting_approval: [
      "routed",
      "ready_for_routing",
      "manual_intervention",
      "cancellation_requested",
    ],
    blocked_by_policy: [
      "ready_for_routing",
      "routed",
      "cancellation_requested",
      "manual_intervention",
    ],
    cancellation_requested: [
      "cancelled",
      ...ORDER_CANCELLABLE,
      "manual_intervention",
    ],
    manual_intervention: except(ORDER_NON_TERMINAL, "manual_intervention"),
    cancelled: [],
  },
  terminal: ["completed", "cancelled"],
  resumable: {
    blocked_by_policy: ["cancellation_requested", "manual_intervention"],
    cancellation_requested: ["cancelled", "manual_intervention"],
    manual_intervention: [],
  },
  admin: (from, to) =>
    from === "manual_intervention" ||
    (from === "blocked_by_policy" &&
      (to === "ready_for_routing" || to === "routed")),
})

// ---------------------------------------------------------------------------
// Supplier order (section 4.1, "Supplier order")
// ---------------------------------------------------------------------------

export const SUPPLIER_ORDER_STATUSES = [
  "draft",
  "awaiting_approval",
  "submission_pending",
  "blocked_by_policy",
  "submission_uncertain",
  "accepted",
  "rejected",
  "processing",
  "partially_shipped",
  "shipped",
  "delivered",
  "cancellation_requested",
  "manual_intervention",
  "cancelled",
] as const
export type SupplierOrderStatus = (typeof SUPPLIER_ORDER_STATUSES)[number]

/**
 * Interpretation: submission_pending -> submission_pending is a table entry
 * (bounded retry after a not_sent attempt; the bound is enforced by the
 * caller). There is no submission_uncertain -> submission_pending.
 * manual_intervention is not resumable; its exits are admin only.
 */
export const SUPPLIER_ORDER: Machine<SupplierOrderStatus> =
  define<SupplierOrderStatus>({
    name: "supplier_order",
    states: SUPPLIER_ORDER_STATUSES,
    transitions: {
      draft: [
        "awaiting_approval",
        "submission_pending",
        "blocked_by_policy",
        "cancellation_requested",
      ],
      awaiting_approval: [
        "submission_pending",
        "draft",
        "cancelled",
        "cancellation_requested",
      ],
      submission_pending: [
        "accepted",
        "rejected",
        "submission_uncertain",
        "submission_pending",
        "blocked_by_policy",
        "awaiting_approval",
        "manual_intervention",
      ],
      blocked_by_policy: ["draft", "cancellation_requested"],
      submission_uncertain: [
        "accepted",
        "rejected",
        "manual_intervention",
        "cancellation_requested",
      ],
      accepted: ["processing", "shipped", "cancellation_requested"],
      rejected: [],
      processing: [
        "partially_shipped",
        "shipped",
        "cancellation_requested",
        "manual_intervention",
      ],
      partially_shipped: ["shipped", "manual_intervention"],
      shipped: ["delivered", "manual_intervention"],
      delivered: [],
      cancellation_requested: [
        "cancelled",
        "draft",
        "awaiting_approval",
        "blocked_by_policy",
        "submission_uncertain",
        "accepted",
        "processing",
      ],
      manual_intervention: [
        "accepted",
        "rejected",
        "cancelled",
        "processing",
        "shipped",
        "delivered",
      ],
      cancelled: [],
    },
    terminal: ["rejected", "cancelled", "delivered"],
    resumable: { cancellation_requested: ["cancelled"] },
    admin: (from, to) =>
      from === "manual_intervention" ||
      (from === "blocked_by_policy" && to === "draft"),
  })

// ---------------------------------------------------------------------------
// Shipment (section 4.1, "Shipment")
// ---------------------------------------------------------------------------

export const SHIPMENT_STATUSES = [
  "pending",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "exception",
  "lost",
  "returned_to_sender",
] as const
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number]

/** Interpretation: exception is itself non-terminal but exception -> exception is not listed. */
export const SHIPMENT: Machine<ShipmentStatus> = define<ShipmentStatus>({
  name: "shipment",
  states: SHIPMENT_STATUSES,
  transitions: {
    pending: ["in_transit", "exception", "lost", "returned_to_sender"],
    in_transit: ["out_for_delivery", "exception", "lost", "returned_to_sender"],
    out_for_delivery: ["delivered", "exception", "lost", "returned_to_sender"],
    delivered: [],
    exception: [
      "in_transit",
      "out_for_delivery",
      "delivered",
      "lost",
      "returned_to_sender",
    ],
    lost: [],
    returned_to_sender: [],
  },
  terminal: ["delivered", "lost", "returned_to_sender"],
})

// ---------------------------------------------------------------------------
// Return (section 4.1, "Return")
// ---------------------------------------------------------------------------

export const RETURN_STATUSES = [
  "requested",
  "under_review",
  "authorised",
  "rejected",
  "escalated",
  "in_transit",
  "received",
  "closed",
  "cancelled",
] as const
export type ReturnStatus = (typeof RETURN_STATUSES)[number]

export const RETURN_REQUEST: Machine<ReturnStatus> = define<ReturnStatus>({
  name: "return_request",
  states: RETURN_STATUSES,
  transitions: {
    requested: ["under_review"],
    under_review: ["authorised", "rejected", "escalated"],
    authorised: ["in_transit", "cancelled"],
    rejected: [],
    escalated: ["authorised", "rejected"],
    in_transit: ["received"],
    received: ["closed"],
    closed: [],
    cancelled: [],
  },
  terminal: ["rejected", "closed", "cancelled"],
})

// ---------------------------------------------------------------------------
// Refund (section 4.1, "Refund")
// ---------------------------------------------------------------------------

export const REFUND_STATUSES = [
  "requested",
  "awaiting_approval",
  "approved",
  "submitted",
  "succeeded",
  "failed",
  "cancelled",
] as const
export type RefundStatus = (typeof REFUND_STATUSES)[number]

/**
 * failed -> approved is admin only (new submission, new idempotency key).
 * No submitted -> submitted; `succeeded` only from the provider's refund state
 * (a caller rule, not expressible in the table). failed -> succeeded
 * (AG-009-03c, IR-W2-31 M2): a lookup found the Stripe refund of one of the
 * attempts succeeded after the request was recorded failed.
 * succeeded -> failed (B167-02): Stripe's refund object of the current
 * attempt itself ended `failed` after it had succeeded (the bank or card
 * issuer returned the money); only from that provider state, never by an
 * admin. `succeeded` is therefore no longer terminal.
 */
export const REFUND_REQUEST: Machine<RefundStatus> = define<RefundStatus>({
  name: "refund_request",
  states: REFUND_STATUSES,
  transitions: {
    requested: ["awaiting_approval", "cancelled"],
    awaiting_approval: ["approved", "cancelled"],
    approved: ["submitted"],
    submitted: ["succeeded", "failed"],
    succeeded: ["failed"],
    failed: ["approved", "cancelled", "succeeded"],
    cancelled: [],
  },
  terminal: ["cancelled"],
  admin: (from, to) => from === "failed" && to === "approved",
})
