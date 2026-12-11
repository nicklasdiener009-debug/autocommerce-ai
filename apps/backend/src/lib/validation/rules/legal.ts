import type { AttestationKind } from "../types"
import { blocked, currentDecision, outcome, type Rule } from "./helpers"

/**
 * Stage 9: legal screen. Only an admin attestation for the current catalogue
 * hash counts (evidence `assumed`), the latest one when there are several;
 * supplier data and AI never do.
 */

function attestation(kind: AttestationKind): Rule {
  return (i) => {
    const current = currentDecision(i, kind)
    if (current?.decision === "rejected")
      return outcome(
        "failed",
        "assumed",
        `An admin rejected the ${kind} check.`,
        { reason_codes: [current.reason_code] }
      )
    if (current?.decision === "confirmed")
      return outcome(
        "passed",
        "assumed",
        `An admin confirmed the ${kind} check.`,
        { decided_by: [current.decided_by] }
      )
    const outdated = i.attestations.some((a) => a.kind === kind)
    return blocked(
      outdated
        ? `The ${kind} confirmation is for older content.`
        : `No admin ${kind} confirmation yet.`,
      {
        reason:
          outdated ? "attestation_outdated" : "attestation_missing",
      }
    )
  }
}

export const legalChecks = {
  safety: attestation("safety"),
  legal: attestation("legal"),
  ip: attestation("ip"),
}
