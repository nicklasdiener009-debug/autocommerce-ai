import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../checkout/constants"
import type {
  EntryDraft,
  EntryStore,
  OrderSource,
  PaymentIntentView,
  RawOrder,
  RefundView,
  StoredEntry,
} from "../ports"
import { stripeReader } from "../read-client"

/** In-memory fakes for the Stripe measurement sync. No network. */

export const STORE = "sc_store1"
export const NOW = new Date("2026-12-11T10:00:00.000Z")

export type Line = { id: string; total: string; vat?: number | null }

export const order = (
  id: string,
  lines: Line[],
  over: Partial<RawOrder> & { pi?: string; captured_at?: string } = {}
): RawOrder => ({
  id,
  sales_channel_id: STORE,
  currency_code: "eur",
  items: lines.map((l) => ({
    id: l.id,
    total: l.total,
    tax_lines: l.vat === null ? [] : [{ rate: l.vat ?? 21 }],
  })),
  payment_collections: [
    {
      status: "completed",
      payments: [
        {
          provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
          captured_at: over.captured_at ?? "2026-12-01T12:00:00.000Z",
          data: {
            payment_intent_id:
              over.pi ?? `pi_${id.replace(/[^A-Za-z0-9]/g, "")}`,
          },
        },
      ],
    },
  ],
  ...over,
})

export const intent = (
  fee: number,
  over: Partial<PaymentIntentView> = {}
): PaymentIntentView => ({
  livemode: false,
  currency: "eur",
  status: "succeeded",
  latest_charge: {
    livemode: false,
    currency: "eur",
    balance_transaction: { fee, currency: "eur" },
  },
  ...over,
})

export const refund = (
  amount: number,
  over: Partial<RefundView> = {}
): RefundView => ({ amount, currency: "eur", status: "succeeded", ...over })

/**
 * A fake of the `stripe` client. Every property access below the root is
 * recorded, so a test can prove that only `retrieve` and `list` were called.
 * Unknown methods (create, update, capture, cancel, ...) exist and record a
 * call too, so a write would be caught rather than crash.
 */
export function fakeStripeClient(data: {
  intents?: Record<string, PaymentIntentView | Error>
  refunds?: Record<string, RefundView[] | Error>
  sessions?: Record<string, { livemode: boolean; payment_intent: unknown }>
}) {
  const calls: string[] = []
  const handlers: Record<string, (...a: any[]) => Promise<unknown>> = {
    "paymentIntents.retrieve": async (id: string) => {
      const v = data.intents?.[id]
      if (!v || v instanceof Error) throw v ?? new Error("no such intent")
      return v
    },
    "refunds.list": async (p: { payment_intent: string }) => {
      const v = data.refunds?.[p.payment_intent] ?? []
      if (v instanceof Error) throw v
      return {
        data: v.map((r, i) => ({ id: `re_${i}`, ...r })),
        has_more: false,
      }
    },
    "checkout.sessions.retrieve": async (id: string) => {
      const v = data.sessions?.[id]
      if (!v) throw new Error("no such session")
      return v
    },
  }
  const node = (path: string[]): any =>
    new Proxy(function () {}, {
      get: (_t, key) => node([...path, String(key)]),
      apply: (_t, _this, args) => {
        const name = path.join(".")
        calls.push(name)
        const h = handlers[name]
        return h ? h(...args) : Promise.resolve({})
      },
    })
  return { client: node([]), calls }
}

export function fakeStripe(data: Parameters<typeof fakeStripeClient>[0]) {
  const f = fakeStripeClient(data)
  return { port: stripeReader(f.client), calls: f.calls }
}

/** In-memory `measurement_entry` rows with strictly rising `entered_at`. */
export function fakeEntries(
  seed: (Omit<StoredEntry, "id" | "entered_at"> & {
    kind: string
    order_line_id: string | null
  })[] = []
) {
  type Row = StoredEntry & { kind: string; order_line_id: string | null }
  let clock = NOW.getTime() - 1_000_000
  let n = 0
  const rows: Row[] = seed.map((s) => ({
    ...s,
    id: `ment_${++n}`,
    entered_at: new Date(++clock),
  }))
  const written: (EntryDraft | Record<string, string>)[] = []
  const store: EntryStore & { fail?: boolean } = {
    async refundsCheckedUntil(store_id) {
      const own = rows.filter(
        (x) => x.kind === "refunds_checked_until" && x.store_id === store_id
      )
      const r = own[own.length - 1]
      return r?.value ?? null
    },
    async newestForLine(kind, order_line_id) {
      const out = new Map<string | null, Row>()
      for (const r of rows)
        if (r.kind === kind && r.order_line_id === order_line_id)
          out.set(r.store_id, r)
      return [...out.values()]
    },
    async addEntry(entry) {
      if (store.fail) throw new Error("db down")
      written.push(entry)
      rows.push({
        id: `ment_${++n}`,
        kind: entry.kind,
        store_id: entry.store_id,
        order_line_id: "order_line_id" in entry ? entry.order_line_id : null,
        value: entry.value,
        entered_at: new Date(++clock),
      })
    },
  }
  return { store, rows, written }
}

export function fakeOrders(
  orders: RawOrder[],
  stores: string[] = [STORE]
): OrderSource & { froms: (Date | null)[] } {
  const froms: (Date | null)[] = []
  return {
    froms,
    storeIds: async () => stores,
    async orders(store_id, from) {
      froms.push(from)
      return orders.filter((o) => o.sales_channel_id === store_id)
    },
  }
}

export function fakeLogger() {
  const lines: string[] = []
  return {
    lines,
    info: (m: string) => lines.push(m),
    warn: (m: string) => lines.push(m),
  }
}
