import type { ExecArgs } from "@medusajs/framework/types"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  buildAccountantExport,
  MONTH,
  monthRange,
} from "../lib/finance/accountant-export"
import { FINANCE_LEDGER_MODULE } from "../modules/finance-ledger"
import type FinanceLedgerModuleService from "../modules/finance-ledger/service"

/**
 *   pnpm --filter @autocommerce/backend accountant:export <store_id> <YYYY-MM> <out_dir>
 * Writes the monthly CSV set (see lib/finance/accountant-export.ts) to out_dir.
 */
export default async function accountantExport({ container, args }: ExecArgs) {
  const [store_id, month, outDir] = args ?? []
  if (!store_id || !MONTH.test(month ?? "") || !outDir)
    throw new Error("usage: accountant:export <store_id> <YYYY-MM> <out_dir>")
  const { from, to } = monthRange(month)
  const svc = container.resolve<FinanceLedgerModuleService>(
    FINANCE_LEDGER_MODULE
  )
  const entries = await svc.exportEntries({ store_id, from, to })
  const { files, totals } = buildAccountantExport({ store_id, month, entries })
  mkdirSync(outDir, { recursive: true })
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(outDir, name), text)
  console.log(
    `[accountant-export] ${month} entries=${entries.length} reconciled=${totals.reconciled} dir=${outDir}`
  )
}
