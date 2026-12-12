/**
 * Weekly owner digest (AG-015-32). Counts and totals only: no order, case,
 * customer or line identifier and no personal data leaves the assembly.
 */
export const DIGEST_TEMPLATE = "owner-digest"
export const DIGEST_ENV = "OWNER_DIGEST_SCHEDULE"
export const SUPPORT_SCAN_MAX = 1000

export type DigestMarket = {
  market: string
  /** Minor units (sum over products). */
  revenue_minor: string
  /** Sum over complete lines only; null when no line is complete. */
  contribution_minor: string | null
  complete_lines: number
  total_lines: number
  paid_orders: number
  test_data: boolean
}

export type StoreDigest = {
  store_id: string
  markets: DigestMarket[]
  /** Customer refunds and chargebacks in the period, from the ledger. */
  refunds: { count: number; minor_by_currency: Record<string, number> }
  chargebacks: { count: number; minor_by_currency: Record<string, number> }
  exceptions: { open: number; high_open: number }
  support: {
    escalated: number
    auto_handled: number
    open: number
    truncated: boolean
  }
  pending_approvals: number
  /** Sources that hit a read limit: the figure is a lower bound. */
  truncated: string[]
  /** Sources that failed: the figure is unknown, never zero. */
  unavailable: string[]
}

export type OwnerDigest = {
  period: { from: string; to: string }
  generated_at: string
  stores: StoreDigest[]
  active_alerts: { rule: string; severity: string; summary: string }[]
  active_pauses: string[]
  unavailable: string[]
}

export type SupportCaseLite = {
  status: string
  created_at: Date | string
  escalation_reasons: unknown
}

export type DigestPorts = {
  stores(): Promise<string[]>
  markets(store_id: string): readonly string[]
  measurement(
    store_id: string,
    market: string,
    from: string,
    to: string
  ): Promise<{
    products: {
      revenue: string
      contribution_complete_lines: string | null
      complete_lines: number
      total_lines: number
      paid_orders: number
    }[]
    test_data: boolean
  }>
  ledger(
    store_id: string,
    kind: "customer_refund_ref" | "chargeback",
    start: Date,
    end: Date
  ): Promise<{
    entries: { currency: string; amount_minor: number }[]
    truncated: boolean
  }>
  exceptions(store_id: string): Promise<{ open: number; high_open: number }>
  /** Newest first; the port stops paging once cases are older than `since`. */
  cases(store_id: string, since: Date, max: number): Promise<SupportCaseLite[]>
  pendingApprovals(
    store_id: string
  ): Promise<{ count: number; truncated: boolean }>
  alerts(): Promise<{ rule: string; severity: string; summary: string }[]>
  pauses(): Promise<string[]>
}
