import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import { PRIVACY_REQUEST_MODULE } from "../modules/privacy-request"
import type PrivacyRequestModuleService from "../modules/privacy-request/service"
import { SUPPORT_MODULE } from "../modules/support"
import type SupportModuleService from "../modules/support/service"
import {
  anonymiseExpiredOrderEmails,
  type OrderEmailStore,
} from "../lib/retention/order-email"
import {
  cutoff,
  fiscalCutoff,
  fiscalYearsFromEnv,
  policyFromEnv,
  retentionMode,
  type RetentionCounts,
} from "../lib/retention/policy"

/**
 * Daily personal-data retention sweep (docs/operations/data-retention.md).
 * Off unless DATA_RETENTION=on; DATA_RETENTION=dry counts what would change
 * and deletes nothing (run dry first, then on). Erases expired contact
 * addresses, redacts customer text of old resolved support cases and clears
 * the free text of decided privacy requests, in batches, skipping rows tied
 * to open cases or open privacy requests, and anonymises the e-mail address
 * of orders past the fiscal retention period (G5, B124-07). Orders,
 * payments, invoices and the finance ledger are never deleted. Each step is
 * independent and idempotent.
 * Only counts are logged and stored (one `retention_run` row per run).
 */
export async function runRetention(
  container: MedusaContainer,
  now = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<(RetentionCounts & { mode: "dry" | "on" }) | null> {
  const mode = retentionMode(env)
  if (mode === "off") return null
  const dry = mode === "dry"
  const logger = container.resolve("logger") as {
    info: (m: string) => void
    warn: (m: string) => void
  }
  const policy = policyFromEnv(env, (v) =>
    logger.warn(formatLog("retention", "env_ignored", { variable: v }))
  )
  const counts = {
    mode: mode as "dry" | "on",
    contacts_erased: 0,
    support_messages_redacted: 0,
    privacy_details_cleared: 0,
    order_emails_anonymised: 0,
  }
  let failed = 0
  const privacy = container.resolve<PrivacyRequestModuleService>(
    PRIVACY_REQUEST_MODULE
  )
  try {
    const r = await privacy.purgeExpired(now, policy, { dry })
    counts.contacts_erased = r.contacts_erased
    counts.privacy_details_cleared = r.privacy_details_cleared
  } catch (e) {
    failed++
    logger.warn(
      formatLog("retention", "privacy_purge_failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
  try {
    const support = container.resolve<SupportModuleService>(SUPPORT_MODULE)
    const r = await support.redactExpiredInbound(
      cutoff(now, policy.support_inbound_days),
      { dry, exclude_case_ids: await privacy.openRequestCaseIds() }
    )
    counts.support_messages_redacted = r.redacted
  } catch (e) {
    failed++
    logger.warn(
      formatLog("retention", "support_redact_failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
  try {
    const years = fiscalYearsFromEnv(env, (v) =>
      logger.warn(formatLog("retention", "env_ignored", { variable: v }))
    )
    const orders = container.resolve<OrderEmailStore>(Modules.ORDER)
    const r = await anonymiseExpiredOrderEmails(
      orders,
      fiscalCutoff(now, years),
      { dry }
    )
    counts.order_emails_anonymised = r.anonymised
  } catch (e) {
    failed++
    logger.warn(
      formatLog("retention", "order_email_failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
  try {
    await privacy.recordRetentionRun({ ...counts, failed_steps: failed })
  } catch (e) {
    logger.warn(
      formatLog("retention", "audit_row_failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
  logger.info(
    formatLog("retention", "sweep", {
      mode,
      contacts: counts.contacts_erased,
      support_messages: counts.support_messages_redacted,
      privacy_details: counts.privacy_details_cleared,
      order_emails: counts.order_emails_anonymised,
      failed_steps: failed,
    })
  )
  return counts
}

export default async function dataRetention(container: MedusaContainer) {
  await runRetention(container)
}

export const config = {
  name: "ac-data-retention",
  schedule: "50 2 * * *",
}
