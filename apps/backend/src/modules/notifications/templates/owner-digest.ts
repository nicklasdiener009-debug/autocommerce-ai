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
  const n = BigInt(minor)
  const abs = n < 0n ? -n : n
  const cents = (abs % 100n).toString().padStart(2, "0")
  return `${n < 0n ? "-" : ""}EUR ${abs / 100n}.${cents}`
}

const sums = (m: Record<string, number>) =>
  Object.entries(m)
    .map(([c, v]) => `${c.toUpperCase()} ${(v / 100).toFixed(2)}`)
    .join(", ") || "none"

export function renderOwnerDigest(
  data: OwnerDigest,
  opts: RenderOptions
): Rendered {
  const env = one(opts.envLabel || "TEST")
  const L: string[] = [
    `[${env}] Weekly business digest, ${data.period.from} to ${data.period.to}`,
    "",
  ]
  for (const s of data.stores) {
    L.push(`Store ${s.store_id}`)
    if (!s.markets.length) L.push("  Revenue and contribution: unknown")
    for (const m of s.markets)
      L.push(
        `  ${m.market}: revenue ${eur(m.revenue_minor)}, contribution ${eur(m.contribution_minor)} (${m.complete_lines}/${m.total_lines} lines complete), paid orders ${m.paid_orders}${m.test_data ? " [test data]" : ""}`
      )
    L.push(
      `  Refunds: ${s.refunds.count} (${sums(s.refunds.minor_by_currency)})`,
      `  Chargebacks: ${s.chargebacks.count} (${sums(s.chargebacks.minor_by_currency)})`,
      `  Open ops exceptions: ${s.exceptions.open} (high or critical: ${s.exceptions.high_open})`,
      `  Support cases: ${s.support.escalated} escalated, ${s.support.auto_handled} auto-handled, ${s.support.open} still open${s.support.truncated ? " (scan truncated)" : ""}`,
      `  Pending approvals: ${s.pending_approvals}`
    )
    if (s.unavailable.length)
      L.push(`  Unavailable: ${s.unavailable.join(", ")}`)
    L.push("")
  }
  if (!data.stores.length) L.push("No stores.", "")
  L.push(
    `Active alerts: ${data.active_alerts.length}`,
    ...data.active_alerts.map((a) => `  ${a.severity} ${a.rule}: ${a.summary}`),
    `Pause states: ${data.active_pauses.length ? data.active_pauses.join(", ") : "none active"}`
  )
  if (data.unavailable.length)
    L.push(`Unavailable: ${data.unavailable.join(", ")}`)
  const text = L.map(one).join("\n")
  return {
    subject: one(
      `[${env}] Weekly business digest ${data.period.from} to ${data.period.to}`
    ),
    text,
    html: `<!doctype html><html><body><pre>${esc(text)}</pre></body></html>`,
  }
}
