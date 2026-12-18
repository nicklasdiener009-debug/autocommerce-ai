import { bigSum } from "../finance/bigsum"

/**
 * Weekly owner digest data (B135-04b). Pure: pre-read rows in, JSON and a
 * text render out. Nothing is sent here. Money is integer minor units, summed
 * as BigInt per currency and returned as strings; no customer data.
 */
export type DigestInput = {
  store_id: string
  from: Date
  /** Exclusive end. */
  to: Date
  orders: {
    id: string
    currency: string
    total_minor: number
    created_at: Date
  }[]
  refunds: {
    id: string
    currency: string
    amount_minor: number
    created_at: Date
  }[]
  exceptions_open: number
  supplier_failures: { supplier_id: string; failed_runs: number }[]
}

export type Digest = {
  store_id: string
  from: string
  to: string
  orders: {
    count: number
    revenue: { currency: string; amount_minor: string }[]
  }
  refunds: {
    count: number
    total: { currency: string; amount_minor: string }[]
  }
  exceptions_open: number
  supplier_failures: { supplier_id: string; failed_runs: number }[]
}

const inRange = (d: Date, from: Date, to: Date) => d >= from && d < to

function byCurrency<T extends { currency: string }>(
  rows: readonly T[],
  amount: (r: T) => number
) {
  const cur = [...new Set(rows.map((r) => r.currency))].sort()
  return cur.map((currency) => ({
    currency,
    amount_minor: bigSum(
      rows.filter((r) => r.currency === currency).map(amount)
    ).toString(),
  }))
}

export function buildWeeklyDigest(input: DigestInput): Digest {
  const orders = input.orders.filter((o) =>
    inRange(o.created_at, input.from, input.to)
  )
  const refunds = input.refunds.filter((r) =>
    inRange(r.created_at, input.from, input.to)
  )
  return {
    store_id: input.store_id,
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    orders: {
      count: orders.length,
      revenue: byCurrency(orders, (o) => o.total_minor),
    },
    refunds: {
      count: refunds.length,
      total: byCurrency(refunds, (r) => r.amount_minor),
    },
    exceptions_open: input.exceptions_open,
    supplier_failures: input.supplier_failures
      .filter((s) => s.failed_runs > 0)
      .sort((a, b) => a.supplier_id.localeCompare(b.supplier_id)),
  }
}

const money = (m: { currency: string; amount_minor: string }[]) =>
  m.length === 0
    ? "0"
    : m
        .map((x) => {
          const n = BigInt(x.amount_minor)
          const neg = n < 0n
          const abs = (neg ? -n : n).toString().padStart(3, "0")
          return `${neg ? "-" : ""}${abs.slice(0, -2)}.${abs.slice(-2)} ${x.currency.toUpperCase()}`
        })
        .join(", ")

const TEXT = {
  nl: {
    title: "Weekoverzicht",
    orders: "Bestellingen",
    revenue: "Omzet",
    refunds: "Terugbetalingen",
    exceptions: "Open uitzonderingen",
    suppliers: "Leveranciersfouten",
    none: "geen",
    runs: "mislukte runs",
  },
  en: {
    title: "Weekly digest",
    orders: "Orders",
    revenue: "Revenue",
    refunds: "Refunds",
    exceptions: "Open exceptions",
    suppliers: "Supplier failures",
    none: "none",
    runs: "failed runs",
  },
} as const

export function renderDigest(d: Digest, language: "nl" | "en"): string {
  const t = TEXT[language]
  return [
    `${t.title} ${d.from.slice(0, 10)} - ${d.to.slice(0, 10)} (${d.store_id})`,
    `${t.orders}: ${d.orders.count}`,
    `${t.revenue}: ${money(d.orders.revenue)}`,
    `${t.refunds}: ${d.refunds.count} (${money(d.refunds.total)})`,
    `${t.exceptions}: ${d.exceptions_open}`,
    `${t.suppliers}: ${
      d.supplier_failures.length === 0
        ? t.none
        : d.supplier_failures
            .map((s) => `${s.supplier_id} ${s.failed_runs} ${t.runs}`)
            .join(", ")
    }`,
  ].join("\n")
}
