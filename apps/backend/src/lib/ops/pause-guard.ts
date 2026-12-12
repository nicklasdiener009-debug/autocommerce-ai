import { type PauseScope, resolveGovernance } from "./governance-port"

/**
 * Pause enforcement for paths that are not yet fully governed
 * (commerce-operations.md 6.5, AG-015-09). A pause must stop price changes,
 * publication, advertising and customer messages even where the full
 * `authorize` call is not wired yet (those paths predate PROMPT-011, and the
 * catalogue levels would deny them outright). These paths ask the bound
 * governance port `isPaused` immediately before they act.
 *
 * Fails closed: no governance module (DenyAllGovernance), a malformed answer
 * or an error all count as paused.
 */
type Resolver = { resolve: (key: string) => unknown }

export type PauseCheck = (scope: PauseScope) => Promise<boolean>

/**
 * `paused`: a definite pause (or no governance module bound: deny-all).
 * `clear`: governance answered "not paused". `unknown`: governance threw or
 * gave a malformed answer. Callers that undo work (the publication recovery
 * job) act only on `paused` and retry later on `unknown` (IR-W2-55 M1).
 */
export type PauseStatus = "paused" | "clear" | "unknown"
export type PauseStatusCheck = (scope: PauseScope) => Promise<PauseStatus>

export function pauseStatus(container: Resolver): PauseStatusCheck {
  return async (scope) => {
    try {
      const paused = await resolveGovernance(container).isPaused(scope)
      if (paused === true) return "paused"
      if (paused === false) return "clear"
      return "unknown"
    } catch {
      return "unknown"
    }
  }
}

/**
 * Fail-closed boolean: anything but a definite "not paused" counts as
 * paused. Enforcement latency is the governance pause cache
 * (`pause_cache_ms`, default 1 s, capped at 5 s by the module).
 */
export function pauseCheck(container: Resolver): PauseCheck {
  const status = pauseStatus(container)
  return async (scope) => (await status(scope)) !== "clear"
}

/** Body of the 409 every pause-guarded route answers. */
export function pausedBody(action: string) {
  return {
    code: "paused",
    message: `${action} is paused by an active governance pause`,
    action,
  }
}
