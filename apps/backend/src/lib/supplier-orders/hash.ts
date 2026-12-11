import { createHash } from "node:crypto"
import type { SupplierOrderRequest } from "./types"

/**
 * Stable hash of what is sent to the supplier (contract 4.4): lines sorted by
 * line_ref, keys in a fixed order, so the same request always hashes the
 * same and a changed line, quantity, cost, currency or destination does not.
 */
export function requestHash(req: SupplierOrderRequest): string {
  const lines = [...req.lines]
    .sort((a, b) =>
      a.line_ref < b.line_ref ? -1 : a.line_ref > b.line_ref ? 1 : 0
    )
    .map((l) => [
      l.line_ref,
      l.supplier_variant_ref,
      l.quantity,
      l.expected_cost_minor,
    ])
  const canonical = JSON.stringify([
    "v1",
    req.supplier_order_id,
    req.order_ref,
    req.currency,
    req.destination_country,
    lines,
  ])
  return createHash("sha256").update(canonical).digest("hex")
}
