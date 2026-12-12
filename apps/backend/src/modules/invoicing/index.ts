import { Module } from "@medusajs/framework/utils"
import InvoicingModuleService from "./service"

/** Sequential, gap-free VAT invoices and credit notes (AG-009-10). */
export const INVOICING_MODULE = "invoicing"

export type { InvoicingModuleService }
export type { InvoiceRow } from "./service"

export default Module(INVOICING_MODULE, { service: InvoicingModuleService })
