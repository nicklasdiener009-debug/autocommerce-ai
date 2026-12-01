/**
 * Pure normalisation functions of the supplier pipeline
 * (supplier-pipeline.md section 6), shared by connectors (AG-004-03),
 * canonical validation and stock/cost sync (AG-004-05).
 */
export { NormaliseError, attempt, type Outcome } from "./errors"
export {
  normaliseText,
  stripHtml,
  boundedOriginal,
  TEXT_LIMITS,
  MAX_RAW_TEXT,
  type TextOptions,
  type TextResult,
} from "./text"
export {
  normaliseAttributes,
  attributeKey,
  convertQuantity,
  specSlug,
  ATTRIBUTE_KEYS,
  MAX_ATTRIBUTES,
  CANONICAL_NUMBER,
  type RawAttribute,
  type NumberFormat,
  type AttributeOptions,
} from "./attributes"
export {
  parseMoney,
  tryParseMoney,
  validateMoney,
  normaliseCurrency,
  formatMinor,
  minorDigits,
  changeBasisPoints,
  ISO_4217_MINOR_DIGITS,
  BASE_CURRENCIES,
  MAX_MAJOR_AMOUNT,
  type MoneyFormat,
  type MoneyOptions,
} from "./money"
export {
  validateGtin,
  gs1CheckDigit,
  GTIN_LENGTHS,
  type GtinResult,
} from "./gtin"
export {
  normaliseStock,
  normaliseQuantity,
  STOCK_STATES,
  MAX_QUANTITY,
  type NormalisedStock,
} from "./stock"
