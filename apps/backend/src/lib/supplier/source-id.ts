/**
 * The one definition of the supplier catalogue source namespace (contract
 * v1.3, security M4; catalogue-import.md section 10). Catalogue import,
 * mapping and stock/cost sync all import it from here.
 */

/** Reserved catalogue source namespace of suppliers. */
export const SUPPLIER_SOURCE_PREFIX = "sup-"

/** Catalogue source ID of a supplier: `sup-<supplier id>`. */
export const supplierSourceId = (supplierId: string) =>
  `${SUPPLIER_SOURCE_PREFIX}${supplierId}`
