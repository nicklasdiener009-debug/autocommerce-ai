import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import { backfillLedgerRefs } from "../workflows/finance/producers"

export const BACKFILL_DEFAULT_DAYS = 7
export const BACKFILL_MAX_DAYS = 90

/** Days of orders a run covers: FINANCE_LEDGER_BACKFILL_DAYS, 1..90, default 7. */
export function backfillDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.FINANCE_LEDGER_BACKFILL_DAYS)
  return Number.isInteger(n) && n >= 1 && n <= BACKFILL_MAX_DAYS
    ? n
    : BACKFILL_DEFAULT_DAYS
}

/**
 * Ledger backfill (finding F-03, review IR-W2-24 F2): replays the capture,
 * refund and supplier-cost producers for recent orders, so a lost event or a
 * failed subscriber is repaired. Idempotent per source reference. Runs only
 * when FINANCE_LEDGER_BACKFILL=on (default off).
 */
export default async function financeLedgerBackfill(
  container: MedusaContainer,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date()
) {
  if (env.FINANCE_LEDGER_BACKFILL !== "on") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const since = new Date(now.getTime() - backfillDays(env) * 86_400_000)
    const r = await backfillLedgerRefs(container, { since }, { now, env })
    logger.info(formatLog("finance_ledger", "backfill.done", { ...r }))
  } catch (e) {
    logger.error(
      formatLog("finance_ledger", "backfill.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-finance-ledger-backfill",
  schedule: "17 * * * *",
}
