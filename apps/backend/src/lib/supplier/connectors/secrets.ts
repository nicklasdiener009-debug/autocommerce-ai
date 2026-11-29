import { ConnectorError, SECRET_REF } from "../contract"

/**
 * The only way supplier secrets are read (supplier-pipeline.md section 3):
 * `process.env[ref]` at call time, for names matching `SECRET_REF` only.
 * Values are never stored, logged, returned by an API or put in an error.
 */
export function createSecretResolver(
  env: Record<string, string | undefined> = process.env
): (ref: string) => string {
  return (ref: string) => {
    if (!SECRET_REF.test(ref)) {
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
