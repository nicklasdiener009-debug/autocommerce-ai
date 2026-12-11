import { buildState, type SourceRead } from "../state"
import type { BusinessState, StateSource } from "../types"

export const STORE = "acstore_test_a"
export const NOW = new Date("2026-12-11T12:00:00.000Z")
export const OBSERVED = "2026-12-11T11:59:59.000Z"

/** A state where every installed source answered with the given counts. */
export function stateWith(
  over: Partial<Record<StateSource, SourceRead>> = {}
): BusinessState {
  return buildState(STORE, NOW, {
    orders: {
      ok: true,
      observed_at: OBSERVED,
      metrics: { "orders.count_24h": 5, "orders.count_7d": 30 },
    },
    supplier_orders: {
      ok: true,
      observed_at: OBSERVED,
      metrics: {
        "supplier_orders.attention_count": 0,
        "supplier_orders.awaiting_approval_count": 0,
      },
    },
    exceptions: {
      ok: true,
      observed_at: OBSERVED,
      metrics: { "exceptions.open_count": 0, "exceptions.high_open_count": 0 },
    },
    ledger: {
      ok: true,
      observed_at: OBSERVED,
      metrics: {
        "ledger.estimated_entries_7d": 0,
        "ledger.pending_entries_7d": 0,
      },
    },
    support: {
      ok: true,
      observed_at: OBSERVED,
      metrics: { "support.open_cases": 0, "support.escalated_cases": 0 },
    },
    campaigns: { ok: false, reason: "source_not_installed" },
    ...over,
  })
}
