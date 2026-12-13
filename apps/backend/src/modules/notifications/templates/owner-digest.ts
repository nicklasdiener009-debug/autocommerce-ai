import type { OwnerDigest } from "../../../lib/owner-digest/types"
import type { RenderOptions, Rendered } from "./index"

/**
 * Weekly owner digest e-mail (AG-015-32). English, plain text plus escaped
 * HTML. Amounts are minor units shown as EUR (both launch markets use EUR);
 * all numbers come from TEST mode while Stripe is in test mode.
 */
const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
const one = (s: string) => s.replace(/[\r\n]+/g, " ")

export function eur(minor: string | number | null): string {
  if (minor === null) return "unknown"
  const n = BigInt(typeof minor === "number" ? Math.round(minor) : minor)
  const abs = n < 0n ? -n : n
  const cents = (abs % 100n).toString().padStart(2, "0")
  return `${n < 0n ? "-" : ""}EUR ${abs / 100n}.${cents}`
}

const sums = (m: Record<string, number>) =>
  Object.entries(m)
    .map(([c, v]) => `${c.toUpperCase()} ${(v / 100).toFixed(2)}`)
    .join(", ") || "none"

type DigestLanguage = "en" | "nl"

/** Copy per language (B148-04). English is the default and unchanged. */
const T = {
  en: {
    title: "Weekly business digest",
    to: "to",
    store: "Store",
    unknownRev: "Revenue and contribution: unknown",
    market: (
      m: string,
      rev: string,
      con: string,
      c: number,
      t: number,
      p: number,
      td: string
    ) =>
      `  ${m}: revenue ${rev}, contribution ${con} (${c}/${t} lines complete), paid orders ${p}${td}`,
    testData: " [test data]",
    refunds: "Refunds (net money out)",
    chargebacks: "Chargebacks (net money out)",
    exceptions: (o: number, h: number) =>
      `Open ops exceptions: ${o} (high or critical: ${h})`,
    support: (e: number, a: number, o: number, tr: string) =>
      `Support cases: ${e} escalated, ${a} auto-handled, ${o} still open${tr}`,
    scanTruncated: " (scan truncated)",
    approvals: "Pending approvals",
    limit: " [at least: read limit hit]",
    unavailable: "Unavailable",
    storesUnknown: "Stores: unknown (store list unavailable)",
    noStores: "No stores.",
    alerts: "Active alerts",
    pauses: "Pause states",
    none: "none active",
    unknown: "unknown",
  },
  nl: {
    title: "Wekelijks bedrijfsoverzicht",
    to: "t/m",
    store: "Winkel",
    unknownRev: "Omzet en bijdrage: onbekend",
    market: (
      m: string,
      rev: string,
      con: string,
      c: number,
      t: number,
      p: number,
      td: string
    ) =>
      `  ${m}: omzet ${rev}, bijdrage ${con} (${c}/${t} regels compleet), betaalde bestellingen ${p}${td}`,
    testData: " [testdata]",
    refunds: "Terugbetalingen (netto geld eruit)",
    chargebacks: "Chargebacks (netto geld eruit)",
    exceptions: (o: number, h: number) =>
      `Open uitzonderingen: ${o} (hoog of kritiek: ${h})`,
    support: (e: number, a: number, o: number, tr: string) =>
      `Supportzaken: ${e} geescaleerd, ${a} automatisch afgehandeld, ${o} nog open${tr}`,
    scanTruncated: " (scan afgekapt)",
    approvals: "Openstaande goedkeuringen",
    limit: " [minimaal: leeslimiet bereikt]",
    unavailable: "Niet beschikbaar",
    storesUnknown: "Winkels: onbekend (winkellijst niet beschikbaar)",
    noStores: "Geen winkels.",
    alerts: "Actieve meldingen",
    pauses: "Pauzestatus",
    none: "geen actief",
    unknown: "onbekend",
  },
} as const

export function renderOwnerDigest(
  data: OwnerDigest & { language?: DigestLanguage },
  opts: RenderOptions
): Rendered {
  const env = one(opts.envLabel || "TEST")
  const t = T[data.language === "nl" ? "nl" : "en"]
  const L: string[] = [
    `[${env}] ${t.title}, ${data.period.from} ${t.to} ${data.period.to}`,
    "",
  ]
  for (const s of data.stores) {
    L.push(`${t.store} ${s.store_id}`)
    if (!s.markets.length) L.push(`  ${t.unknownRev}`)
    for (const m of s.markets)
      L.push(
        t.market(
          m.market,
          eur(m.revenue_minor),
          m.contribution_minor === null ? t.unknown : eur(m.contribution_minor),
          m.complete_lines,
          m.total_lines,
          m.paid_orders,
          m.test_data ? t.testData : ""
        )
      )
    const lb = (k: string) => (s.truncated?.includes(k) ? t.limit : "")
    L.push(
      `  ${t.refunds}: ${s.refunds.count} (${sums(s.refunds.minor_by_currency)})${lb("refunds")}`,
      `  ${t.chargebacks}: ${s.chargebacks.count} (${sums(s.chargebacks.minor_by_currency)})${lb("chargebacks")}`,
      `  ${t.exceptions(s.exceptions.open, s.exceptions.high_open)}`,
      `  ${t.support(s.support.escalated, s.support.auto_handled, s.support.open, s.support.truncated ? t.scanTruncated : "")}`,
      `  ${t.approvals}: ${s.pending_approvals}${lb("approvals")}`
    )
    if (s.unavailable.length)
      L.push(`  ${t.unavailable}: ${s.unavailable.join(", ")}`)
    L.push("")
  }
  if (!data.stores.length)
    L.push(
      data.unavailable.includes("stores") ? t.storesUnknown : t.noStores,
      ""
    )
  L.push(
    `${t.alerts}: ${data.active_alerts.length}`,
    ...data.active_alerts.map((a) => `  ${a.severity} ${a.rule}: ${a.summary}`),
    `${t.pauses}: ${data.active_pauses.length ? data.active_pauses.join(", ") : t.none}`
  )
  if (data.unavailable.length)
    L.push(`${t.unavailable}: ${data.unavailable.join(", ")}`)
  const text = L.map(one).join("\n")
  return {
    subject: one(
      `[${env}] ${t.title} ${data.period.from} ${t.to} ${data.period.to}`
    ),
    text,
    html: `<!doctype html><html lang="${data.language === "nl" ? "nl" : "en"}"><body><pre>${esc(text)}</pre></body></html>`,
  }
}
