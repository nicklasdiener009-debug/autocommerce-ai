import type { SupplierStatus } from "../../../../lib/supplier/contract"

export const SUPPLIER_STATUSES: readonly SupplierStatus[] = [
  "configured",
  "active",
  "paused",
  "failing",
  "disabled",
]
