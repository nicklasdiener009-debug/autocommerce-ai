/** Canonical → catalogue mapping (supplier-pipeline.md section 7.2). */
export {
  SupplierCatalogueSync,
  quarantineCode,
  CHUNK,
  type CatalogueSyncOptions,
  type CatalogueSyncResult,
  type SupplierCatalogueRules,
} from "./sync"
export {
  toFeedProduct,
  derivedSku,
  contentHash,
  linkData,
  catalogueProvenance,
  MappingError,
  DEFAULT_OPTION,
  CATALOGUE_GROUPS,
  supplierSourceId,
} from "./to-feed"
