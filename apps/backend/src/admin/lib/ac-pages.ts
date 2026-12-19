/** Pages of the control centre, in navigation order (admin paths). */
export const CC_PAGES = [
  { path: "/control-centre", key: "overview" },
  { path: "/control-centre/exceptions", key: "exceptions" },
  { path: "/control-centre/approvals", key: "approvals" },
  { path: "/control-centre/budgets", key: "budgets" },
  { path: "/control-centre/pauses", key: "pauses" },
  { path: "/control-centre/audit", key: "audit" },
  { path: "/control-centre/supplier-orders", key: "supplierOrders" },
  { path: "/control-centre/finance", key: "finance" },
  { path: "/control-centre/chargebacks", key: "chargebacks" },
  { path: "/control-centre/support", key: "support" },
  { path: "/control-centre/self-service", key: "selfService" },
  { path: "/control-centre/wave-2/post-purchase", key: "postPurchase" },
  { path: "/control-centre/wave-2/order-ops", key: "orderOps" },
  { path: "/control-centre/wave-2/pricing", key: "pricing" },
  { path: "/control-centre/wave-2/marketing", key: "marketing" },
  { path: "/control-centre/wave-2/stores", key: "stores" },
  { path: "/control-centre/launch", key: "launch" },
  { path: "/control-centre/launch-readiness", key: "launchReadiness" },
  { path: "/control-centre/wave-2/commerce-ceo", key: "commerceCeo" },
] as const

export type CcPageKey = (typeof CC_PAGES)[number]["key"]
export const CC_PAGE_KEYS: readonly CcPageKey[] = CC_PAGES.map((p) => p.key)
