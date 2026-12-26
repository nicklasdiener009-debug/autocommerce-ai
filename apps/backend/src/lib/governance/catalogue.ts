/**
 * Runtime action catalogue (commerce-operations.md 6.6, frozen v1 list).
 * An action that is not here is unknown and always denied. Every `financial`
 * entry names its `budget_category`.
 */
export const ACTION_CATEGORIES = ["read", "controlled", "restricted"] as const
export type ActionCategory = (typeof ACTION_CATEGORIES)[number]

export const ACTION_EFFECTS = [
  "none",
  "internal",
  "external",
  "financial",
] as const
export type ActionEffect = (typeof ACTION_EFFECTS)[number]

export const BUDGET_CATEGORIES = [
  "ai",
  "advertising",
  "supplier_purchase",
  "refund",
  "infrastructure",
  "other",
] as const
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number]

export type AutonomyLevel = 0 | 1 | 2 | 3 | 4 | 5

export type CatalogueEntry = {
  action: string
  category: ActionCategory
  effect: ActionEffect
  default_level: AutonomyLevel
  /** Level for `effect_mode: "simulation"` outside production (6.2 step 6). */
  simulation_level?: AutonomyLevel
  max_data_age_s?: number
  budget_category?: BudgetCategory
  /** Only admin actors pass (6.2 step 4); set on the `governance.*` family. */
  admin_only?: boolean
  /**
   * IR-W2-140 M2: the action stays approval-gated. An autonomy setting above
   * level 3 needs an owner `decision_ref` (rules.ts), and the policy caps an
   * effective level above 3 without one back to 3 (policy.ts step 6).
   */
  approval_gated?: boolean
}

const entries: CatalogueEntry[] = [
  {
    action: "supplier_order.submit",
    category: "restricted",
    effect: "financial",
    default_level: 0,
    simulation_level: 4,
    budget_category: "supplier_purchase",
    max_data_age_s: 900,
  },
  {
    action: "supplier_order.cancel",
    category: "restricted",
    effect: "external",
    default_level: 3,
  },
  {
    action: "refund.execute",
    category: "restricted",
    effect: "financial",
    default_level: 0,
    budget_category: "refund",
  },
  {
    action: "refund.request",
    category: "controlled",
    effect: "internal",
    default_level: 4,
  },
  {
    action: "order.cancel",
    category: "controlled",
    effect: "internal",
    default_level: 3,
  },
  {
    // B135-03: release an order held by risk screening; always an owner
    // approval (level 3; level 0 would mean disabled), never autonomous
    // without an owner decision (IR-W2-140).
    action: "order.risk_release",
    category: "restricted",
    effect: "internal",
    default_level: 3,
    approval_gated: true,
  },
  {
    action: "return.authorise",
    category: "controlled",
    effect: "internal",
    default_level: 3,
  },
  {
    action: "customer_message.send",
    category: "restricted",
    effect: "external",
    default_level: 0,
  },
  {
    action: "support.draft",
    category: "read",
    effect: "none",
    default_level: 4,
  },
  {
    action: "price.apply",
    category: "restricted",
    effect: "external",
    default_level: 0,
  },
  {
    action: "price.propose",
    category: "controlled",
    effect: "internal",
    default_level: 4,
  },
  {
    action: "campaign.activate",
    category: "restricted",
    effect: "financial",
    default_level: 0,
    simulation_level: 3,
    budget_category: "advertising",
  },
  {
    action: "campaign.draft",
    category: "controlled",
    effect: "internal",
    default_level: 4,
  },
  {
    action: "ai.invoke",
    category: "restricted",
    effect: "financial",
    default_level: 0,
    budget_category: "ai",
  },
  {
    action: "publication.publish",
    category: "restricted",
    effect: "external",
    default_level: 3,
  },
  {
    action: "store.activate",
    category: "restricted",
    effect: "external",
    default_level: 0,
  },
  {
    action: "market.activate",
    category: "restricted",
    effect: "external",
    default_level: 0,
  },
]

/**
 * `governance.*` (6.6, admin only). Any well-formed action under the
 * `governance.` prefix belongs to this family; it is internal, and the
 * admin-only rule (6.2 step 4) is what restricts it.
 */
export const GOVERNANCE_FAMILY: Omit<CatalogueEntry, "action"> = {
  category: "restricted",
  effect: "internal",
  default_level: 4,
  admin_only: true,
}
const GOVERNANCE_ACTION = /^governance\.[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/

export const CATALOGUE: Readonly<Record<string, Readonly<CatalogueEntry>>> =
  Object.freeze(
    Object.fromEntries(entries.map((e) => [e.action, Object.freeze(e)]))
  )

export const CATALOGUE_ACTIONS = Object.freeze(Object.keys(CATALOGUE))

/** The catalogue entry, or null when the action is unknown. */
export function lookupAction(action: unknown): Readonly<CatalogueEntry> | null {
  if (typeof action !== "string") return null
  if (Object.prototype.hasOwnProperty.call(CATALOGUE, action)) {
    return CATALOGUE[action]
  }
  if (action.length <= 128 && GOVERNANCE_ACTION.test(action)) {
    return { action, ...GOVERNANCE_FAMILY }
  }
  return null
}

/** External or financial effect: level >= 3 needs a decision_ref (6.5). */
export function hasOutsideEffect(
  entry: Pick<CatalogueEntry, "effect">
): boolean {
  return entry.effect === "external" || entry.effect === "financial"
}

/** Read model for GET /admin/ac/governance/catalogue. */
export function catalogueView() {
  return {
    actions: entries.map((e) => ({ ...e })),
    families: [{ pattern: "governance.*", ...GOVERNANCE_FAMILY }],
  }
}
