import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure } from "../lib/alerts/medusa"
import {
  ossAlertDedupeKey,
  ossAlertInformational,
  ossThreshold,
  type ThresholdDocument,
} from "../lib/invoicing/oss-threshold"
import { vatSchemeFromEnv, type VatScheme } from "../lib/invoicing/vat-scheme"
import { formatLog } from "../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../lib/ops/exception-port"
import { INVOICING_MODULE } from "../modules/invoicing"
import { STORE_LAUNCH_MODULE } from "../modules/store-launch/setup"

/** The threshold is seller-wide (one seller for all stores), not per store. */
export const OSS_ALERT_STORE_ID = "global"

export type OssAlertPorts = {
  /** Invoices and credit notes of every store issued in [from, to). Read-only. */
  listDocuments(from: Date, to: Date): Promise<ThresholdDocument[]>
  /** True when an exception with this key was ever opened (any status). */
  alreadyRaised(dedupe_key: string): Promise<boolean>
}

export type OssAlertRun = {
  year: number
  level: string
  cross_border_net_minor: string
  prev_year_net_minor: string
  non_eur_documents: number
  opened: number
  skipped?: string
}

/**
 * Reads this and last calendar year's documents, and opens at most one ops
 * exception per level per year (warn80 at >= EUR 8,000, over at > EUR 10,000
 * or when last year was over). Never changes an invoice or a VAT setting.
 */
export async function runOssThresholdAlert(
  ports: OssAlertPorts,
  exceptions: ExceptionPort,
  opts: { sellerCountry: string; scheme: VatScheme | null; now: Date }
): Promise<OssAlertRun> {
  const year = opts.now.getUTCFullYear()
  const from = new Date(Date.UTC(year - 1, 0, 1))
  const to = new Date(Date.UTC(year + 1, 0, 1))
  const docs = await ports.listDocuments(from, to)
  const r = ossThreshold(docs, opts.sellerCountry, opts.now)
  const out: OssAlertRun = {
    year: r.year,
    level: r.level,
    cross_border_net_minor: r.cross_border_net_minor.toString(),
    prev_year_net_minor: r.prev_year_net_minor.toString(),
    non_eur_documents: r.non_eur_documents,
    opened: 0,
  }
  if (r.level === "ok") return out
  const key = ossAlertDedupeKey(r.year, r.level)
  if (await ports.alreadyRaised(key)) return out
  const info = ossAlertInformational(opts.scheme)
  const over = r.level === "over"
  const res = await exceptions.open({
    kind: "risk_review",
    severity: info ? "low" : over ? "high" : "medium",
    store_id: OSS_ALERT_STORE_ID,
    subject_type: "oss_threshold",
    subject_id: `oss_threshold_${r.year}`,
    dedupe_key: key,
    reason_code: over ? "oss_threshold_over" : "oss_threshold_warn80",
    evidence: {
      year: r.year,
      level: r.level,
      cross_border_net_minor: out.cross_border_net_minor,
      prev_year_net_minor: out.prev_year_net_minor,
      threshold_minor: "1000000",
      currency: "EUR",
      vat_scheme: opts.scheme ?? "undecided",
      informational: info,
      non_eur_documents: r.non_eur_documents,
      doc: "docs/operations/vat-oss.md",
    },
    responsible_role: "finance",
    recommended_action: info
      ? "none_oss_union_registered"
      : over
        ? "register_oss_union_now"
        : "prepare_oss_union_registration",
    retry_eligible: false,
    approval_required: false,
  })
  if (res.created) out.opened = 1
  return out
}

/** Read-only wiring: invoicing documents of every store, exception history. */
export function containerOssAlertPorts(c: MedusaContainer): OssAlertPorts {
  return {
    listDocuments: async (from, to) => {
      const stores: { id: string }[] = await c
        .resolve<any>(STORE_LAUNCH_MODULE)
        .listStores()
      const inv = c.resolve<any>(INVOICING_MODULE)
      const all: ThresholdDocument[] = []
      for (const s of stores)
        all.push(...(await inv.listForPeriod(s.id, from, to)))
      return all
    },
    alreadyRaised: async (dedupe_key) => {
      const exc = c.resolve<any>(EXCEPTION_PORT_KEY)
      for (let offset = 0; ; offset += 200) {
        const page = await exc.list({
          store_id: OSS_ALERT_STORE_ID,
          kind: "risk_review",
          limit: 200,
          offset,
        })
        const rows: { dedupe_key: string }[] = page.exceptions
        if (rows.some((e) => e.dedupe_key === dedupe_key)) return true
        if (rows.length < 200) return false
      }
    },
  }
}

/** Daily OSS threshold check (B165-10). Never throws. */
export default async function ossThresholdAlert(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const r = await runOssThresholdAlert(
      containerOssAlertPorts(container),
      container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort,
      {
        sellerCountry: process.env.LEGAL_SELLER_COUNTRY ?? "",
        scheme: vatSchemeFromEnv(),
        now: new Date(),
      }
    )
    logger.info(formatLog("invoicing", "oss_threshold.run", r))
  } catch (e) {
    logger.error(
      formatLog("invoicing", "oss_threshold.failed", {
        code:
          (e as { code?: string })?.code ??
          ((e as Error)?.message === "seller_country_not_eu"
            ? "seller_country_not_eu"
            : "unknown"),
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-oss-threshold-alert",
  schedule: "41 5 * * *",
}
