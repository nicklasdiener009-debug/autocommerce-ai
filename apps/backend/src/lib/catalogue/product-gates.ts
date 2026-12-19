import { gpsrStatus } from "../product-safety"

/**
 * Product data gates (B184-05). One pure answer to "may this product be listed
 * and bought?": GPSR safety data, at least one image, a country of origin, a
 * positive selling price on every variant and (when known) a supplier cost.
 * Reasons are stable codes; an empty list means the gates pass. Fail closed:
 * anything unreadable is a gap.
 */
export type ProductGateInput = {
  /** metadata.ac_safety */
  safety: unknown
  images: readonly string[]
  /** ISO country of origin; defaults to the manufacturer country in `safety`. */
  origin?: string | null
  /** Selling price per variant, minor units. */
  prices_minor: readonly (number | null | undefined)[]
  /** Supplier cost per variant, minor units; `undefined` = not checked here. */
  costs_minor?: readonly (number | null | undefined)[]
}

const positive = (n: unknown): boolean =>
  typeof n === "number" && Number.isFinite(n) && n > 0

function originOf(i: ProductGateInput): string | null {
  const own = typeof i.origin === "string" ? i.origin.trim() : ""
  if (/^[A-Z]{2}$/.test(own)) return own
  const m = (i.safety as { manufacturer?: { country?: unknown } } | null)
    ?.manufacturer?.country
  return typeof m === "string" && /^[A-Z]{2}$/.test(m) ? m : null
}

export function productGaps(
  i: ProductGateInput,
  opts: { require_gpsr?: boolean; require_origin?: boolean } = {}
): string[] {
  const out: string[] = []
  if (opts.require_gpsr !== false) out.push(...gpsrStatus(i.safety).reasons)
  if (!i.images.some((u) => typeof u === "string" && u.trim().length > 0))
    out.push("no_images")
  if (opts.require_origin !== false && !originOf(i)) out.push("no_origin")
  if (i.prices_minor.length === 0 || !i.prices_minor.every(positive))
    out.push("no_price")
  if (
    i.costs_minor &&
    (i.costs_minor.length === 0 || !i.costs_minor.every(positive))
  )
    out.push("no_cost")
  return out
}

/** Markdown table of the products with gaps (for the launch report). */
export function gapReport(
  rows: readonly { id: string; gaps: readonly string[] }[]
): string {
  const bad = rows.filter((r) => r.gaps.length > 0)
  const lines = [
    `Products checked: ${rows.length}, with gaps: ${bad.length}`,
    "",
    "| product | missing |",
    "|---|---|",
    ...bad.map((r) => `| ${r.id} | ${r.gaps.join(", ")} |`),
  ]
  return lines.join("\n") + "\n"
}
