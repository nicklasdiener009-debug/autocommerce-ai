import type { SafeLogger } from "../../supplier/contract"
import {
  checkExpiry,
  type CheckOptions,
  type ExpiryDeps,
  type ExpiryResult,
} from "./check"

/**
 * Checks many links (product-lifecycle.md section 7.1, "Expiry"). One failing
 * link never stops the rest: it is counted and comes round again. Logs hold
 * IDs, codes and counts only.
 */

/** Lifecycle rows read per page while looking for links in state 5. */
const PAGE = 500

export interface ExpiryLinks {
  /**
   * Links in state 5 after `after`, in a stable order, from the next `take`
   * lifecycle rows. `next` is null when there are no more rows. Includes
   * links whose supplier record was deleted.
   */
  validated(
    after: string | null,
    take: number
  ): Promise<{ link_ids: string[]; next: string | null }>
  /** A supplier's links in state 5. */
  validatedOfSupplier(supplier_id: string): Promise<string[]>
  ofVariant(
    supplier_id: string,
    external_variant_id: string
  ): Promise<string | null>
}

export type SweepDeps = ExpiryDeps & { links: ExpiryLinks; logger: SafeLogger }

export type ExpiryCounts = Record<ExpiryResult["outcome"], number> & {
  checked: number
  errors: number
}

const noCounts = (): ExpiryCounts => ({
  checked: 0,
  unchanged: 0,
  expired: 0,
  repaired: 0,
  needs_launch_handling: 0,
  busy: 0,
  errors: 0,
})

const codeOf = (e: unknown): string => {
  const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown }
  return String(code ?? name ?? "unknown")
}

export async function checkLinks(
  deps: SweepDeps,
  link_ids: string[],
  opts: CheckOptions,
  counts = noCounts()
): Promise<ExpiryCounts> {
  for (const link_id of link_ids) {
    counts.checked++
    try {
      const r = await checkExpiry(deps, link_id, opts)
      counts[r.outcome]++
      if (r.outcome !== "unchanged" && r.outcome !== "busy")
        deps.logger.info(`validation_expiry.${r.outcome}`, {
          link_id,
          ...(r.run_id && { run_id: r.run_id }),
          ...(r.reasons.length && { reasons: r.reasons.join(":") }),
          ...(opts.dry_run && { dry_run: true }),
        })
    } catch (e) {
      counts.errors++
      deps.logger.warn("validation_expiry.check_failed", {
        link_id,
        code: codeOf(e),
      })
    }
  }
  return counts
}

/**
 * One sweep over the links in state 5, starting after `after` and checking at
 * most `limit`. `next` is where the following sweep continues; null means the
 * end was reached and it starts again from the beginning.
 */
export async function sweepExpiry(
  deps: SweepDeps,
  opts: CheckOptions & { after?: string | null; limit?: number }
): Promise<{ counts: ExpiryCounts; next: string | null }> {
  const { limit = Infinity } = opts
  const counts = noCounts()
  let next = opts.after ?? null
  do {
    const page = await deps.links.validated(next, PAGE)
    const ids = page.link_ids.slice(0, limit - counts.checked)
    await checkLinks(deps, ids, opts, counts)
    next = ids.length < page.link_ids.length ? ids[ids.length - 1] : page.next
  } while (next !== null && counts.checked < limit)
  return { counts, next }
}

/** Runs `check` without letting it fail or hold up the caller. */
export function inBackground(
  check: () => Promise<unknown>,
  onError: (code: string) => void
): void {
  void (async () => {
    try {
      await check()
    } catch (e) {
      onError(codeOf(e))
    }
  })().catch(() => undefined)
}
