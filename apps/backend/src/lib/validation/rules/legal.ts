import { ATTESTATION_KINDS, type AttestationKind } from "../types"
import { blocked, outcome, type Rule } from "./helpers"

/**
 * Stage 9: legal screen. Only an admin attestation for the current catalogue
 * hash counts (evidence `assumed`); supplier data and AI never do.
 */

function attestation(kind: AttestationKind): Rule {
  return (i) => {
    const mine = i.attestations.filter((a) => a.kind === kind)
    const current = mine.filter((a) => a.catalogue_hash === i.catalogue_hash)
    // A rejection for the current content wins over any confirmation.
    if (current.some((a) => a.decision === "rejected"))
      return outcome(
        "failed",
        "assumed",
        `An admin rejected the ${kind} check.`,
        {
          reason_codes: current
            .filter((a) => a.decision === "rejected")
            .map((a) => a.reason_code)
            .sort(),
        }
      )
    if (current.some((a) => a.decision === "confirmed"))
      return outcome(
        "passed",
        "assumed",
        `An admin confirmed the ${kind} check.`,
        {
          decided_by: current
            .filter((a) => a.decision === "confirmed")
            .map((a) => a.decided_by)
            .sort(),
        }
      )
    return blocked(
      mine.length > 0
        ? `The ${kind} confirmation is for older content.`
        : `No admin ${kind} confirmation yet.`,
      {
        reason:
          mine.length > 0 ? "attestation_outdated" : "attestation_missing",
      }
    )
  }
}

export const legalChecks = Object.fromEntries(
  ATTESTATION_KINDS.map((k) => [k, attestation(k)])
) as Record<AttestationKind, Rule>
