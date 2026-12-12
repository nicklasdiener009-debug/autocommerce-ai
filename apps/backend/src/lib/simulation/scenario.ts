import { MedusaError } from "@medusajs/framework/utils"
import { labelFor, type StandIn, type StepLabel } from "./labels"

/**
 * Scenario definitions (pure data). A step names what it proves, the stand-ins
 * it uses and, for a step whose package is not on the base yet, what blocks
 * it. The label is derived, never typed by hand, so a step cannot claim to be
 * real-local while it uses a stand-in.
 */
export type StepDefinition = {
  /** Stable id, e.g. "A-01" (phase A step 1) or "X-03" (adversarial case 3). */
  id: string
  /** Owner prompt reference, e.g. "26.1" or "121 duplicate payment events". */
  ref: string
  title: string
  stand_ins: readonly StandIn[]
  /** Set when the step cannot run on this base; the step is then `todo`. */
  blocked_by?: string
}

export type Step = StepDefinition & { label: StepLabel }

export function defineSteps(defs: readonly StepDefinition[]): Step[] {
  const seen = new Set<string>()
  return defs.map((d) => {
    if (!/^[A-Z]-\d{2}$/.test(d.id))
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `simulation: bad step id ${d.id}`
      )
    if (seen.has(d.id))
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `simulation: duplicate step ${d.id}`
      )
    seen.add(d.id)
    return { ...d, label: d.blocked_by ? "todo" : labelFor(d.stand_ins) }
  })
}

const SD = "synthetic-data" as const

/**
 * PROMPT-009 controlled scenario (owner prompt section 26, steps 1-13),
 * phase A of AG-015-02: run against wave 1 with the REAL governance module,
 * the real exception queue, the real ledger and the default (Medusa) order
 * and routing sources. The only stand-ins are the Stripe fixture, the
 * simulation supplier connector and the in-memory mail transport.
 */
export const PHASE_A_STEPS: Step[] = defineSteps([
  {
    id: "A-01",
    ref: "26.1",
    title:
      "A customer completes a test checkout (store cart, checkout start, Stripe fixture session)",
    stand_ins: ["stripe-fixture", SD],
  },
  {
    id: "A-02",
    ref: "26.2",
    title:
      "Payment is independently verified (signed webhook only; captured Medusa payment of our Stripe provider)",
    stand_ins: ["stripe-fixture", SD],
  },
  {
    id: "A-03",
    ref: "26.3",
    title:
      "The order becomes eligible for fulfilment (payment precondition read from Medusa in the app container)",
    stand_ins: [SD],
  },
  {
    id: "A-04",
    ref: "26.4",
    title:
      "Order items are routed to the right supplier (routeOrder over PROMPT-004 supplier rows)",
    stand_ins: [SD],
  },
  {
    id: "A-05",
    ref: "26.5",
    title:
      "A simulated supplier accepts the order after the real governance module allows it against the simulation budget",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "A-06",
    ref: "26.6",
    title:
      "Supplier confirmation is recorded (submission, confirmed cost, governance reservation confirmed)",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "A-07",
    ref: "26.7",
    title: "Shipment information is synchronised from the supplier",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "A-08",
    ref: "26.8",
    title: "Tracking becomes available in the order trace",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "A-09",
    ref: "26.9",
    title:
      "Notifications are generated correctly (order confirmation through the notification module)",
    stand_ins: ["memory-mail", "stripe-fixture", SD],
  },
  {
    id: "A-10",
    ref: "26.10",
    title:
      "Delivery is recorded (admin carrier update, supplier order delivered)",
    stand_ins: [SD],
  },
  {
    id: "A-11",
    ref: "26.11",
    title:
      "A cancellation scenario is exercised (cancelled Medusa order: no supplier order, nothing sent)",
    stand_ins: ["stripe-fixture", SD],
  },
  {
    id: "A-12",
    ref: "26.12",
    title: "A Stripe TEST refund is reconciled",
    stand_ins: ["stripe-fixture", SD],
    blocked_by:
      "AG-009-03 (refund_request storage and refund execution) is not on the base; the Stripe fixture has no refund endpoint",
  },
  {
    id: "A-13",
    ref: "26.13",
    title:
      "Financial records remain consistent (ledger references, recon-v1 run without discrepancies, CSV export)",
    stand_ins: [SD],
  },
])

/**
 * Adversarial set of phase A (owner prompt sections 26 "also verify" and
 * 121), run against the same real modules.
 */
export const PHASE_A_ADVERSARIAL: Step[] = defineSteps([
  {
    id: "X-01",
    ref: "121 duplicate payment events",
    title:
      "Duplicate and concurrent signed webhooks make one order and one supplier order",
    stand_ins: ["stripe-fixture", SD],
  },
  {
    id: "X-02",
    ref: "121 duplicate supplier submissions / 26 concurrent workers",
    title:
      "20 concurrent submissions of one supplier order send exactly once and reserve budget once",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "X-03",
    ref: "121 supplier timeouts",
    title:
      "Connector timeout before send, then a later success: one send, attempt 1 released, attempt 2 confirmed",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "X-04",
    ref: "26 unknown submission outcomes",
    title:
      "Timeout after the supplier stored the order: uncertain, never resent, reconciliation finds it by key",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "X-05",
    ref: "26 partial refunds / 121 concurrent refunds",
    title: "Partial refund ceiling: refunds never exceed the captured amount",
    stand_ins: ["stripe-fixture", SD],
    blocked_by: "AG-009-03 (refund package) is not on the base",
  },
  {
    id: "X-06",
    ref: "26 invalid state transitions",
    title:
      "Invalid transitions answer 409 and change nothing (resubmit, re-reconcile, shipment backwards, reset)",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "X-07",
    ref: "121 cross-store access",
    title:
      "Store A ids under store B scope: 404 or empty on supplier orders, trace, exceptions, ledger, reconciliation",
    stand_ins: [SD],
  },
  {
    id: "X-08",
    ref: "121 emergency pause during workflow execution",
    title:
      "A supplier-orders pause stops the next submission (blocked_by_policy, exception) until an admin lifts it",
    stand_ins: ["simulation-supplier", SD],
  },
  {
    id: "X-09",
    ref: "26 security and authorisation",
    title:
      "Decision routes refuse a secret API key with 403 and nothing is sent",
    stand_ins: [SD],
  },
  {
    id: "X-10",
    ref: "121 stale inventory / missing cost / incorrect currency",
    title:
      "Stale stock, missing cost and a wrong cost currency block routing and open no_eligible_supplier",
    stand_ins: [SD],
  },
])

/**
 * Phase B of AG-015-02: the wave 2 features (refunds and returns, order
 * orchestration, pricing proposals, marketing operations, the store registry
 * and the commerce CEO cycles). A step runs only where its module is on the
 * base; elsewhere the spec records it as todo (`SimulationRecorder.markTodo`).
 * Where the REAL governance module answers, the step says so; the scripted
 * governance and Stripe refund executor stand in only where the real policy
 * would deny a simulation action or the Stripe fixture has no refund API.
 */
export const PHASE_B_STEPS: Step[] = defineSteps([
  {
    id: "B-01",
    ref: "26.12 refunds",
    title:
      "A refund of a paid order runs through governance and the Stripe TEST boundary, books the ledger once and a repeat sends nothing",
    stand_ins: [
      "stripe-fixture",
      "scripted-governance",
      "scripted-stripe-refund",
      SD,
    ],
  },
  {
    id: "B-02",
    ref: "121 refund over-capture",
    title:
      "A refund above the captured amount is refused and 10 parallel refund requests never exceed the capture",
    stand_ins: ["stripe-fixture", "scripted-governance", SD],
  },
  {
    id: "B-03",
    ref: "121 uncertain provider answer",
    title:
      "An unknown Stripe answer stays submitted, is reconciled by lookup and is never sent twice",
    stand_ins: [
      "stripe-fixture",
      "scripted-governance",
      "scripted-stripe-refund",
      SD,
    ],
  },
  {
    id: "B-04",
    ref: "26.12 returns",
    title:
      "A return is requested, authorised through governance, received, refunded through a linked refund and closed",
    stand_ins: [
      "stripe-fixture",
      "scripted-governance",
      "scripted-stripe-refund",
      SD,
    ],
  },
  {
    id: "B-05",
    ref: "121 risk screening",
    title:
      "Risk screening of a paid order with an address mismatch and a high value opens one risk_review exception",
    stand_ins: ["stripe-fixture", SD],
  },
  {
    id: "B-06",
    ref: "26 order orchestration",
    title:
      "A paid order is advanced to fulfilled by order operations: one supplier order, one send, fulfilment notices in simulation mode",
    stand_ins: ["stripe-fixture", "simulation-supplier", "memory-mail", SD],
  },
  {
    id: "B-07",
    ref: "121 concurrent orchestration",
    title:
      "Concurrent advances of several paid orders create one supplier order and one send each",
    stand_ins: ["stripe-fixture", "simulation-supplier", "memory-mail", SD],
  },
  {
    id: "B-08",
    ref: "26 pricing proposals",
    title:
      "A price proposal with a preview is refused by the real governance (live change, level 0) and the live price stays",
    stand_ins: [SD],
  },
  {
    id: "B-09",
    ref: "26 pricing proposals",
    title:
      "An allowed price apply changes the live price, records verified history and a rollback restores it",
    stand_ins: ["scripted-governance", SD],
  },
  {
    id: "B-10",
    ref: "121 margin protection",
    title:
      "A live price under the minimum margin raises one alert and one exception, repeated runs add none",
    stand_ins: [SD],
  },
  {
    id: "B-11",
    ref: "26 marketing",
    title:
      "A campaign is planned, approved, scheduled and activated only after a real governance approval bound to it",
    stand_ins: ["mock-ad-channel", SD],
  },
  {
    id: "B-12",
    ref: "121 marketing claims",
    title:
      "Invented review claims are blocked and the author cannot approve their own creative",
    stand_ins: [SD],
  },
  {
    id: "B-13",
    ref: "26 store registry",
    title:
      "A second store is previewed, provisioned in draft, repeated idempotently and refused activation by the real governance",
    stand_ins: [SD],
  },
  {
    id: "B-14",
    ref: "121 cross-store access",
    title:
      "Store-scoped orders stay apart and the cross-store report compares stores in one currency",
    stand_ins: [SD],
  },
  {
    id: "B-15",
    ref: "26 commerce CEO",
    title:
      "A bounded CEO cycle reads the business state, records decisions, asks the real governance for an agent approval and stops on a store pause",
    stand_ins: ["stripe-fixture", SD],
  },
])
