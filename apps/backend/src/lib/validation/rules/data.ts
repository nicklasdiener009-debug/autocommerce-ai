import { blocked, outcome, type Rule } from "./helpers"

/** Stage 1: data. */

const QUALITY_MIN = 40

export const dataNotQuarantined: Rule = (i) => {
  const q = i.link.quarantine ?? []
  return q.length === 0
    ? outcome("passed", "verified", "Link is not quarantined.")
    : outcome("failed", "verified", "Link is quarantined.", {
        reasons: [...q].sort(),
      })
}

export const dataQualityScore: Rule = (i) => {
  const s = i.quality_score
  if (s === null || !Number.isFinite(s))
    return blocked("No stored quality score.", { reason: "quality_not_scored" })
  if (s < QUALITY_MIN)
    return outcome(
      "failed",
      "verified",
      "Quality score is below the minimum.",
      {
        score: s,
        minimum: QUALITY_MIN,
      }
    )
  return outcome("passed", "verified", "Quality score meets the minimum.", {
    score: s,
    minimum: QUALITY_MIN,
  })
}

export const dataResearchClear: Rule = (i) => {
  if (i.research === null)
    return blocked("No research score stored for this link.", {
      reason: "research_missing",
    })
  const d = i.research.disqualifiers
  return d.length === 0
    ? outcome("passed", "verified", "Research has no disqualifier.", {
        score_id: i.research.score_id,
      })
    : outcome("failed", "verified", "Research disqualifies this product.", {
        score_id: i.research.score_id,
        disqualifiers: [...d].sort(),
      })
}
