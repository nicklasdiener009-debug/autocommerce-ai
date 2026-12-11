import {
  competitorRowSchema,
  type CompetitorRow,
} from "../../modules/pricing/rules"
import { log, pricingService, type Resolver } from "./store-prices"

/**
 * Competitor price data (brief AG-012-02 item 4, commerce-operations.md 7.2).
 * Observations come only from a source registered as authorised under
 * COMPETITOR_SOURCE_KEY; the default is `unavailable`. Nothing is scraped.
 * Source rows are untrusted data: validated, never followed, and never an
 * input to apply (recommend-v1 records competitor data as informational).
 */
export type CompetitorSource =
  | { id: string; status: "unavailable" }
  | {
      id: string
      status: "authorised"
      kind: "live" | "simulation"
      observe(input: {
        store_id: string
        variant_ids: string[]
      }): Promise<unknown[]>
    }

export const UNAVAILABLE_COMPETITOR_SOURCE: CompetitorSource = {
  id: "unavailable",
  status: "unavailable",
}

export const COMPETITOR_SOURCE_KEY = "pricing_competitor_source"

export function resolveCompetitorSource(container: Resolver): CompetitorSource {
  try {
    const v = container.resolve(COMPETITOR_SOURCE_KEY) as
      CompetitorSource | undefined
    if (
      v &&
      v.status === "authorised" &&
      typeof v.observe === "function" &&
      (v.kind === "live" || v.kind === "simulation") &&
      /^[a-z0-9_-]{1,64}$/.test(v.id)
    )
      return v
  } catch {
    // not bound
  }
  return UNAVAILABLE_COMPETITOR_SOURCE
}

export async function collectCompetitorPrices(
  container: Resolver,
  input: { store_id: string; variant_ids: string[] },
  now: Date = new Date()
): Promise<
  | { status: "unavailable"; source: string }
  | {
      status: "collected"
      source: string
      kind: "live" | "simulation"
      recorded: number
      rejected: number
    }
> {
  const source = resolveCompetitorSource(container)
  if (source.status !== "authorised")
    return { status: "unavailable", source: source.id }
  const raw = await source.observe(input)
  const wanted = new Set(input.variant_ids)
  const rows: CompetitorRow[] = []
  let rejected = 0
  for (const r of Array.isArray(raw) ? raw.slice(0, 1000) : []) {
    const parsed = competitorRowSchema.safeParse(r)
    if (parsed.success && wanted.has(parsed.data.variant_id))
      rows.push(parsed.data)
    else rejected++
  }
  if (rejected)
    log(container, "competitors.rows_rejected", { source: source.id, rejected })
  const recorded = await pricingService(container).recordObservations(
    input.store_id,
    { id: source.id, kind: source.kind },
    rows,
    now
  )
  return {
    status: "collected",
    source: source.id,
    kind: source.kind,
    recorded,
    rejected,
  }
}
