import { StoreRegistryError } from "./errors"

/**
 * Registry status of a store (commerce-operations.md 9.2). `active` is
 * reachable only through the governance action `store.activate` (level 0
 * until an owner decision), never through a plain transition.
 */
export const STORE_STATUSES = [
  "draft",
  "staging",
  "active",
  "paused",
  "archived",
] as const
export type StoreStatus = (typeof STORE_STATUSES)[number]

export const STORE_ACTIVATE_ACTION = "store.activate"

/** Statuses a provisioning run may create a store in. */
export const INITIAL_STATUSES = ["draft", "staging"] as const
export type InitialStatus = (typeof INITIAL_STATUSES)[number]

/** Transitions that need no governance. `active` is never one of them. */
const PLAIN: Readonly<Record<StoreStatus, readonly StoreStatus[]>> = {
  draft: ["staging", "archived"],
  staging: ["draft", "archived"],
  active: ["paused"],
  paused: ["staging", "archived"],
  archived: [],
}

/** Statuses `store.activate` may start from: first activation and recovery. */
export const ACTIVATABLE_FROM: readonly StoreStatus[] = ["staging", "paused"]

export const isStoreStatus = (v: unknown): v is StoreStatus =>
  (STORE_STATUSES as readonly unknown[]).includes(v)

/** The plain transitions allowed from a status. */
export const plainTransitions = (from: StoreStatus): readonly StoreStatus[] =>
  PLAIN[from]

/**
 * Checks a plain status change. Throws 409 `activation_requires_governance`
 * for `active` and 409 `invalid_transition` for anything not in the table.
 */
export function assertPlainTransition(from: StoreStatus, to: StoreStatus) {
  if (to === "active")
    throw new StoreRegistryError(
      "activation_requires_governance",
      409,
      "a store becomes active only through store.activate"
    )
  if (!PLAIN[from].includes(to))
    throw new StoreRegistryError(
      "invalid_transition",
      409,
      `a ${from} store cannot become ${to}`
    )
}

/** Throws 409 `invalid_transition` unless activation may start from `from`. */
export function assertActivatable(from: StoreStatus) {
  if (!ACTIVATABLE_FROM.includes(from))
    throw new StoreRegistryError(
      "invalid_transition",
      409,
      `a ${from} store cannot become active`
    )
}
