import type { MedusaContainer } from "@medusajs/framework/types"
import { PRIVACY_REQUEST_MODULE } from "../modules/privacy-request"
import type PrivacyRequestModuleService from "../modules/privacy-request/service"
import { SUPPORT_MODULE } from "../modules/support"
import type SupportModuleService from "../modules/support/service"
import {
  cutoff,
  policyFromEnv,
  type RetentionCounts,
} from "../lib/retention/policy"

/**
 * Daily personal-data retention sweep (docs/operations/data-retention.md):
 * erases expired contact addresses, redacts customer text of old resolved
 * support cases and clears the free text of decided privacy requests.
 * Orders, payments, invoices and the finance ledger are never touched.
 * Each step is independent and idempotent; one failing does not stop the
 * others, and only counts are logged.
 */
export async function runRetention(
  container: MedusaContainer,
  now = new Date()
): Promise<RetentionCounts> {
  const logger = container.resolve("logger") as {
    info: (m: string) => void
    warn: (m: string) => void
  }
  const policy = policyFromEnv()
  const counts: RetentionCounts = {
    contacts_erased: 0,
    support_messages_redacted: 0,
    privacy_details_cleared: 0,
  }
  try {
    const privacy = container.resolve<PrivacyRequestModuleService>(
      PRIVACY_REQUEST_MODULE
    )
    const r = await privacy.purgeExpired(now, policy)
    counts.contacts_erased = r.contacts_erased
    counts.privacy_details_cleared = r.privacy_details_cleared
  } catch (e) {
    logger.warn(
      `[retention] privacy_purge_failed error=${e instanceof Error ? e.name : "unknown"}`
    )
  }
  try {
    const support = container.resolve<SupportModuleService>(SUPPORT_MODULE)
    const r = await support.redactExpiredInbound(
      cutoff(now, policy.support_inbound_days)
    )
    counts.support_messages_redacted = r.redacted
  } catch (e) {
    logger.warn(
      `[retention] support_redact_failed error=${e instanceof Error ? e.name : "unknown"}`
    )
  }
  logger.info(
    `[retention] sweep contacts_erased=${counts.contacts_erased} support_messages_redacted=${counts.support_messages_redacted} privacy_details_cleared=${counts.privacy_details_cleared}`
  )
  return counts
}

export default async function dataRetention(container: MedusaContainer) {
  await runRetention(container)
}

export const config = {
  name: "ac-data-retention",
  schedule: "30 3 * * *",
}
