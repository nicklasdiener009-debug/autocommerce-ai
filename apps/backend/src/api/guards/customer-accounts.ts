import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

/**
 * Guest checkout only (D-016, B182-01). The first stores have no customer
 * accounts, yet Medusa still serves customer registration, login and password
 * reset. Left open they let anyone (1) learn whether an address has an
 * account (register answers 200 for a new address and 401 for a taken one)
 * and (2) claim a victim's address before per-store accounts exist: Medusa
 * allows one account per address across all stores (verification spike
 * V-11). So every customer auth and customer route answers the same 404 as
 * an unknown route, before any database read, unless
 * CUSTOMER_ACCOUNTS_ENABLED is exactly "true" (read per request). Admin
 * logins (`/auth/user/*`) and guest checkout are not affected.
 */
export const CUSTOMER_ACCOUNT_PATHS = [
  "/auth/customer/*",
  "/store/customers",
  "/store/customers/*",
] as const

const NOT_FOUND = { type: "not_found", message: "Not found" }

export function customerAccountsEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env.CUSTOMER_ACCOUNTS_ENABLED === "true"
}

export function refuseCustomerAccounts(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (customerAccountsEnabled()) {
    next()
    return
  }
  res.status(404).json(NOT_FOUND)
}
