/**
 * `order-contribution-v1` and `measurement-v1` rules (product-lifecycle.md
 * section 8.1). Pure: no database, network, clock or logging.
 */
export { splitOrderFee } from "./fee-split"
export { labelFor, type LabelInput } from "./label"
export {
  orderLineContribution,
  sortReasons,
  type OrderLineOptions,
} from "./order-line"
export { poissonRange, type PoissonRange } from "./poisson"
export {
  productMeasurement,
  type ProductMeasurementOptions,
  type ProductMeasurementResult,
} from "./product"
