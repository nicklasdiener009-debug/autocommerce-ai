import { blocked, outcome, type Rule } from "./helpers"

/** Stage 1: data. */

const QUALITY_MIN = 40

/** Import results that are a defect of the link itself. */
const BAD_RESULTS = ["failed", "blocked", "quarantined"]
/** The only import results that pass; anything else is unknown evidence. */
const GOOD_RESULTS = ["applied", "no_change"]

export const dataNotQuarantined: Rule = (i) => {
  const q = i.link.quarantine ?? []
  const result = i.link.last_result
  if (q.length > 0)
    return outcome("failed", "verified", "Link is quarantined.", {
      reasons: [...q].sort(),
    })
  if (result !== null && BAD_RESULTS.includes(result))
    return outcome("failed", "verified", "The last import did not succeed.", {
      last_result: result,
    })
  if (result === null)
    return blocked("The last import result is unknown.", {
      reason: "last_result_missing",
    })
  if (!GOOD_RESULTS.includes(result))
    return blocked("The last import is not finished.", {
      reason: "last_result_not_final",
      last_result: result,
    })
  return outcome("passed", "verified", "Link is not quarantined.", {
    last_result: result,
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
