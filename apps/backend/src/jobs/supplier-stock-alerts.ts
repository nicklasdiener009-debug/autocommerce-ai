import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../lib/ops/exception-port"
import { containerStockAlertPorts } from "../lib/stock-alerts/medusa"
import { stockAlertConfig, stockAlertsEnabled } from "../lib/stock-alerts/rules"
import { runStockAlerts } from "../lib/stock-alerts/run"

/**
 * Supplier stock alerts (AG-009-09). Off unless SUPPLIER_STOCK_ALERTS_ENABLED
 * is on. Opens ops exceptions for published products whose supplier stock is
 * low or stale; alert only, never unpublishes. Never throws.
 */
export default async function supplierStockAlerts(container: MedusaContainer) {
  if (!stockAlertsEnabled()) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const r = await runStockAlerts(
      containerStockAlertPorts(container),
      container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort,
      stockAlertConfig()
    )
    logger.info(formatLog("supplier", "stock_alerts.run", r))
  } catch (e) {
    logger.error(
      formatLog("supplier", "stock_alerts.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-supplier-stock-alerts",
  schedule: "23 * * * *",
}
