import type { ImageFact, CheckStatus } from "../types"
import {
  blocked,
  cmp,
  isDemoPath,
  outcome,
  parseTime,
  sorted,
  worstOf,
  type Rule,
} from "./helpers"

/** Stage 4: images (limits: product-lifecycle.md section 7.1, "Images"). */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MIN_SIDE_FAIL = 300
export const MIN_SIDE_WARN = 800
export const MAX_SIDE_FAIL = 6000
const FORMATS = ["jpeg", "png", "webp", "avif"]

type Verdict = { status: CheckStatus; reason: string }

function judge(img: ImageFact): Verdict {
  if (img.kind === "local_demo") {
    // Never fetched, so only the exact bundled path form is trusted.
    if (!isDemoPath(img.url))
      return { status: "failed", reason: "not_demo_path" }
    return img.outcome === "ok"
      ? { status: "passed", reason: "local_demo" }
      : { status: "blocked", reason: "demo_not_ok" }
  }
  switch (img.outcome) {
    case "not_checked":
    case "host_not_allowed":
    case "unreachable":
      return { status: "blocked", reason: img.outcome }
    case "unsafe":
    case "too_large":
    case "bad_format":
      return { status: "failed", reason: img.outcome }
    case "ok":
      break
  }
  if (img.format === null)
    return { status: "blocked", reason: "format_unknown" }
  if (!FORMATS.includes(img.format))
    return { status: "failed", reason: "bad_format" }
  const { bytes, width: w, height: h } = img
  if (
    bytes === null ||
    !Number.isInteger(bytes) ||
    bytes <= 0 ||
    parseTime(img.checked_at) === null
  )
    return { status: "blocked", reason: "facts_incomplete" }
  if (bytes > MAX_IMAGE_BYTES)
    return { status: "failed", reason: "too_large" }
  if (w === null || h === null || !(w > 0) || !(h > 0))
    return { status: "blocked", reason: "dimensions_unknown" }
  if (Math.min(w, h) < MIN_SIDE_FAIL)
    return { status: "failed", reason: "too_small" }
  if (Math.max(w, h) > MAX_SIDE_FAIL)
    return { status: "failed", reason: "too_large_dimensions" }
  if (Math.min(w, h) < MIN_SIDE_WARN)
    return { status: "passed_with_warnings", reason: "low_resolution" }
  return { status: "passed", reason: "ok" }
}

export const imagesValid: Rule = (i) => {
  if (i.images.length === 0)
    return blocked("The product has no images.", { reason: "no_images" })
  const verdicts = i.images.map((img) => ({ url: img.url, ...judge(img) }))
  const status = worstOf(verdicts.map((v) => v.status))
  const problems = verdicts
    .filter((v) => v.status !== "passed")
    .map((v) => ({ url: v.url, status: v.status, reason: v.reason }))
    .sort((a, b) => cmp(a.url + a.reason, b.url + b.reason))
  const details = { images: verdicts.length, problems }
  switch (status) {
    case "failed":
      return outcome(
        "failed",
        "verified",
        "An image is unsafe, too large or badly formatted.",
        details
      )
    case "blocked":
      return blocked("An image has not been checked.", details)
    case "passed_with_warnings":
      return outcome(
        "passed_with_warnings",
        "verified",
        "An image has low resolution.",
        details
      )
    default:
      return outcome("passed", "verified", "All images are valid.", {
        images: verdicts.length,
        kinds: sorted([...new Set(i.images.map((m) => m.kind))]),
      })
  }
}
