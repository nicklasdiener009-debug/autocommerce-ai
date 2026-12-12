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

export function pauseCheck(container: Resolver): PauseCheck {
  return async (scope) => {
    try {
      const paused = await resolveGovernance(container).isPaused(scope)
      return paused !== false
    } catch {
      return true
    }
  }
}

/** Body of the 409 every pause-guarded route answers. */
export function pausedBody(action: string) {
  return {
    code: "paused",
    message: `${action} is paused by an active governance pause`,
    action,
  }
}
