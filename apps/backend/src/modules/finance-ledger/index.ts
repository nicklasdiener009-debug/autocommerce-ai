import { Module } from "@medusajs/framework/utils"
import FinanceLedgerModuleService from "./service"

export const FINANCE_LEDGER_MODULE = "finance_ledger"

export { REMOVED_WRITERS, EXPORT_MAX_ROWS, RECON_MAX_ORDERS } from "./service"
export type { FinanceLedgerModuleService }

export default Module(FINANCE_LEDGER_MODULE, {
  service: FinanceLedgerModuleService,
})
