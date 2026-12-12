import { Module } from "@medusajs/framework/utils"
import CommerceAnalyticsModuleService from "./service"

export const COMMERCE_ANALYTICS_MODULE = "commerce_analytics"

export { CommerceAnalyticsError } from "./errors"
export { REPORT_IDENTIFIER_KEYS, SOURCE_NOTE_CODES } from "./rules"
export type { SourceNoteCode } from "./rules"
export type {
  AddEntryInput,
  EntriesAsOfInput,
  MeasurementEntryRow,
  MeasurementReportRow,
  OrderRefundInput,
  OrderRefundResult,
  OrderRefundRow,
  StoreReportInput,
} from "./service"
export type { CommerceAnalyticsModuleService }

export default Module(COMMERCE_ANALYTICS_MODULE, {
  service: CommerceAnalyticsModuleService,
})
