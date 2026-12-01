import { ConnectorError, SECRET_REF } from "../contract"

/** Pipeline configuration variables that are never secrets of a supplier. */
export const RESERVED_SUPPLIER_VARS = new Set([
  "SUPPLIER_FEED_DIR",
  "SUPPLIER_FEED_HOSTS",
  "SUPPLIER_API_HOSTS",
  "SUPPLIER_TEST_ALLOW_LOCALHOST",
  "SUPPLIER_ADMIN_RATE_LIMIT",
])

/** `<NAME>` after the prefix: upper-case words joined by single underscores (AG8-33). */
export const SECRET_NAME = /^[A-Z0-9]+(_[A-Z0-9]+)*$/

/** `SUPPLIER_<ID>__`: the supplier ID upper-cased, hyphens as underscores (contract v1.2, AG8-32). */
export function secretRefPrefix(supplierId: string): string {
  return `SUPPLIER_${supplierId.toUpperCase().replace(/-/g, "_")}__`
}

/** true when `ref` is a secret name that belongs to this supplier. */
export function isSupplierSecretRef(supplierId: string, ref: string): boolean {
  const prefix = secretRefPrefix(supplierId)
  return (
    SECRET_REF.test(ref) &&
    !RESERVED_SUPPLIER_VARS.has(ref) &&
    ref.startsWith(prefix) &&
    SECRET_NAME.test(ref.slice(prefix.length))
  )
}

/**
 * The only way supplier secrets are read (supplier-pipeline.md section 3):
 * `process.env[ref]` at call time, only for names bound to this supplier
 * (`SUPPLIER_<ID>__<NAME>`), so one supplier's config can never send another
 * supplier's key. Values are never stored, logged, returned or put in an error.
 */
export function createSecretResolver(
  env: Record<string, string | undefined> = process.env,
  supplierId?: string
): (ref: string) => string {
  return (ref: string) => {
    if (supplierId !== undefined && !isSupplierSecretRef(supplierId, ref)) {
      throw new ConnectorError(
        "config_invalid",
        "secret_ref is not bound to this supplier (SUPPLIER_<ID>__<NAME>)"
      )
    }
    if (!SECRET_REF.test(ref) || RESERVED_SUPPLIER_VARS.has(ref)) {
      throw new ConnectorError(
        "config_invalid",
        "secret_ref is not a SUPPLIER_* variable name"
      )
    }
    const value = env[ref]
    if (value === undefined || value === "") {
      // The ref name is not secret and helps the operator; the value never appears.
      throw new ConnectorError(
        "auth_secret_missing",
        `secret ${ref} is not set`
      )
    }
    if (/[\r\n\u0000]/.test(value)) {
      throw new ConnectorError(
        "config_invalid",
        `secret ${ref} contains a line break`
      )
    }
    return value
  }
}
