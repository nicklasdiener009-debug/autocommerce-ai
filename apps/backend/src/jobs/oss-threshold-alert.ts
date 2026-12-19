import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure } from "../lib/alerts/medusa"
import {
  DEFAULT_OSS_TIMEZONE,
  foreignVatDedupeKey,
  ossAlertDedupeKey,
  ossAlertInformational,
  ossDispatchDedupeKey,
  ossThreshold,
  yearIn,
  type ThresholdDocument,
} from "../lib/invoicing/oss-threshold"
import { vatSchemeFromEnv, type VatScheme } from "../lib/invoicing/vat-scheme"
import { formatLog } from "../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../lib/ops/exception-port"
import { INVOICING_MODULE } from "../modules/invoicing"
import { SUPPLIER_ORDER_MODULE } from "../modules/supplier-order"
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
  other_dispatch_countries: string[]
  foreign_vat_countries: string[]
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
  opts: {
    sellerCountry: string
    scheme: VatScheme | null
    now: Date
    /** Seller timezone for the calendar-year cut (default Europe/Amsterdam). */
    timeZone?: string
  }
): Promise<OssAlertRun> {
  const tz = opts.timeZone ?? DEFAULT_OSS_TIMEZONE
  const year = yearIn(opts.now, tz)
  // One day of slack each side: the local year starts up to 14 h from UTC's.
  const DAY = 86_400_000
  const from = new Date(Date.UTC(year - 1, 0, 1) - DAY)
  const to = new Date(Date.UTC(year + 1, 0, 1) + DAY)
  const docs = await ports.listDocuments(from, to)
  const r = ossThreshold(docs, opts.sellerCountry, opts.now, tz)
  const out: OssAlertRun = {
    year: r.year,
    level: r.level,
    cross_border_net_minor: r.cross_border_net_minor.toString(),
    prev_year_net_minor: r.prev_year_net_minor.toString(),
    non_eur_documents: r.non_eur_documents,
    opened: 0,
    other_dispatch_countries: r.other_dispatch_countries,
    foreign_vat_countries: r.foreign_vat_countries,
  }
  const info0 = ossAlertInformational(opts.scheme)
  // B170-05: goods dispatched from another country are outside the home-VAT
  // route whatever the total is. One high exception per year and country.
  for (const c of r.other_dispatch_countries) {
    const k = ossDispatchDedupeKey(r.year, c)
    if (await ports.alreadyRaised(k)) continue
    const res = await exceptions.open({
      kind: "risk_review",
      severity: "high",
      store_id: OSS_ALERT_STORE_ID,
      subject_type: "oss_dispatch",
      subject_id: `oss_dispatch_${r.year}_${c}`,
      dedupe_key: k,
      reason_code: "oss_dispatch_other_ms",
      evidence: {
        year: r.year,
        dispatch_country: c,
        vat_scheme: opts.scheme ?? "undecided",
        doc: "docs/operations/vat-oss.md",
      },
      responsible_role: "finance",
      recommended_action:
        c === "unknown"
          ? "set_supplier_dispatch_countries"
          : "dispatch_outside_home_route_check_supply_chain",
      retry_eligible: false,
      approval_required: false,
    })
    if (res.created) out.opened += 1
  }
  for (const c of r.foreign_vat_countries) {
    const k = foreignVatDedupeKey(r.year, c)
    if (await ports.alreadyRaised(k)) continue
    const res = await exceptions.open({
      kind: "risk_review",
      severity: "high",
      store_id: OSS_ALERT_STORE_ID,
      subject_type: "oss_dispatch",
      subject_id: `foreign_vat_${r.year}_${c}`,
      dedupe_key: k,
      reason_code: `foreign_vat_registration_needed_${c.toLowerCase()}`,
      evidence: {
        year: r.year,
        dispatch_country: c,
        informational: info0,
        doc: "docs/operations/vat-oss.md",
      },
      responsible_role: "finance",
      recommended_action: "register_for_vat_in_dispatch_country",
      retry_eligible: false,
      approval_required: false,
    })
    if (res.created) out.opened += 1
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
  if (res.created) out.opened += 1
  return out
}

/**
 * Dispatch country per supplier id from SUPPLIER_DISPATCH_COUNTRIES
 * ("sup_a=DE,sup_b=NL"; ISO alpha-2). A supplier not listed is unknown.
 */
export function supplierDispatchCountries(
  raw: string | undefined = process.env.SUPPLIER_DISPATCH_COUNTRIES
): Map<string, string> {
  const m = new Map<string, string>()
  for (const part of (raw ?? "").split(",")) {
    const [id, c] = part.split("=").map((x) => x.trim())
    if (id && /^[A-Za-z]{2}$/.test(c ?? "")) m.set(id, c.toUpperCase())
  }
  return m
}

/** order_line_id -> dispatch country (null unknown); undefined = no supplier order (own stock). */
async function dispatchByLine(
  svc: { getTrace(order_id: string, store_id: string): Promise<any> },
  order_id: string,
  store_id: string,
  countries: Map<string, string>
): Promise<any> {
  let trace: any
  try {
    trace = await svc.getTrace(order_id, store_id)
  } catch (e) {
    if ((e as { status?: number })?.status === 404) return undefined
    throw e
  }
  const out = new Map<string, string | null>()
  for (const so of trace.supplier_orders ?? []) {
    if (so.status === "cancelled") continue
    for (const it of so.items ?? [])
      out.set(
        String(it.order_line_id),
        countries.get(String(so.supplier_id)) ?? null
      )
  }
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
      const supplierOrders = c.resolve<any>(SUPPLIER_ORDER_MODULE)
      const countries = supplierDispatchCountries()
      for (const s of stores) {
        const docs: ThresholdDocument[] = await inv.listForPeriod(
          s.id,
          from,
          to
        )
        // Dispatch country per item line from the order's supplier orders
        // (read-only), once per order. No supplier order = own stock.
        const byOrder = new Map<string, (string | null)[] | undefined>()
        for (const d of docs) {
          const row = d as ThresholdDocument & {
            order_id?: string
            document: ThresholdDocument["document"] & {
              lines?: { kind?: string; order_line_id?: string }[]
            }
          }
          const items = (row.document.lines ?? []).filter(
            (l) => l.kind === "item"
          )
          const credit = d.series === "credit_note"
          if (!row.order_id || (!items.length && !credit)) {
            all.push(d)
            continue
          }
          if (!byOrder.has(row.order_id))
            byOrder.set(
              row.order_id,
              await dispatchByLine(
                supplierOrders,
                row.order_id,
                s.id,
                countries
              )
            )
          const map = byOrder.get(row.order_id) as unknown as
            Map<string, string | null> | undefined
          all.push(
            map
              ? {
                  ...d,
                  // A credit note follows the dispatch of the whole order.
                  dispatch_countries: credit
                    ? [...new Set(map.values())]
                    : items.map((l) => map.get(l.order_line_id ?? "") ?? null),
                }
              : d
          )
        }
      }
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
        timeZone: process.env.OSS_YEAR_TIMEZONE || DEFAULT_OSS_TIMEZONE,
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
