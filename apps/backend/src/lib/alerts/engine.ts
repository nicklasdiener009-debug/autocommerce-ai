import type {
  Alert,
  AlertCondition,
  AlertRule,
  AlertSink,
  Signals,
} from "./types"
import { DEFAULT_RULES } from "./rules"

/** Repeat a still-failing alert at most this often (observability.md: 6 h). */
export const REPEAT_MS = 6 * 60 * 60 * 1000

/** Mail and webhook idempotency key of one alert delivery. */
export const alertKey = (a: Alert) =>
  `alert:${a.rule}:${a.key}:${a.kind}:${a.at}`

/**
 * Per alert id: when it was last sent and, when some sink failed while
 * another delivered (B140-05 G1), the alert time and the sinks still owed it.
 * Those sinks are retried every pass with the same alert (same `at`, so the
 * same mail idempotency key) until delivered, recovered or repeated.
 */
export type AlertState = Record<
  string,
  { last_sent: number; pending?: { at: string; sinks: string[] } }
>

export interface AlertStateStore {
  load(): Promise<AlertState>
  /** Saving the state also clears every recorded intent (same transaction). */
  save(state: AlertState): Promise<void>
  /**
   * Optional delivery intents (B140-05b G6): the alert time recorded, and
   * committed outside the pass transaction, before an alert is delivered. A
   * pass that crashes after delivery but before `save` leaves its intent, and
   * the next pass reuses that time, so the same mail key, never a new mail.
   */
  intents?: {
    load(): Promise<Record<string, string>>
    save(id: string, at: string): Promise<void>
  }
}

export class MemoryAlertStateStore implements AlertStateStore {
  private state: AlertState = {}
  async load() {
    return { ...this.state }
  }
  async save(s: AlertState) {
    this.state = { ...s }
  }
}

const cid = (c: Pick<AlertCondition, "rule" | "key">) => `${c.rule}:${c.key}`

export type RunResult = {
  fired: Alert[]
  recovered: Alert[]
  suppressed: number
  /** Alerts re-delivered this pass to sinks that failed before. */
  retried?: Alert[]
}

/**
 * One evaluation pass. Fires on a new condition, repeats at most every
 * REPEAT_MS while it persists, sends one "recovered" when it clears. A sink
 * that throws never blocks the others; if every sink fails the state is not
 * advanced, so the next pass retries.
 */
export async function runAlerts(opts: {
  signals: Signals
  sinks: AlertSink[]
  store: AlertStateStore
  now?: () => number
  rules?: AlertRule[]
  onSinkError?: (sinkId: string, err: unknown) => void
}): Promise<RunResult> {
  const now = (opts.now ?? Date.now)()
  const iso = new Date(now).toISOString()
  const state = await opts.store.load()
  const current = new Map<string, AlertCondition>()
  for (const r of opts.rules ?? DEFAULT_RULES)
    for (const c of r.evaluate(opts.signals)) current.set(cid(c), c)

  const toSend: Alert[] = []
  const toRetry: { id: string; alert: Alert; sinks: string[] }[] = []
  let suppressed = 0
  for (const [id, c] of current) {
    const prev = state[id]
    if (!prev || now - prev.last_sent >= REPEAT_MS)
      toSend.push({ ...c, kind: "firing", at: iso })
    else {
      suppressed++
      if (prev.pending?.sinks.length)
        toRetry.push({
          id,
          alert: { ...c, kind: "firing", at: prev.pending.at },
          sinks: prev.pending.sinks,
        })
    }
  }
  const next: AlertState = { ...state }
  const retried: Alert[] = []
  for (const r of toRetry) {
    const still: string[] = []
    for (const sid of r.sinks) {
      const s = opts.sinks.find((x) => x.id === sid)
      if (!s) continue // sink no longer configured: nothing owed
      try {
        await s.deliver(r.alert)
      } catch (e) {
        opts.onSinkError?.(s.id, e)
        still.push(sid)
      }
    }
    if (still.length < r.sinks.length) retried.push(r.alert)
    next[r.id] = still.length
      ? { ...next[r.id], pending: { at: r.alert.at, sinks: still } }
      : { last_sent: next[r.id].last_sent }
  }
  for (const id of Object.keys(state)) {
    if (current.has(id)) continue
    const [rule, ...rest] = id.split(":")
    toSend.push({
      rule: rule as Alert["rule"],
      key: rest.join(":"),
      severity: "SEV3",
      summary: `Recovered: ${id}`,
      details: {},
      kind: "recovered",
      at: iso,
    })
  }

  const intents = (await opts.store.intents?.load()) ?? {}
  const fired: Alert[] = []
  const recovered: Alert[] = []
  for (const a of toSend) {
    if (opts.store.intents) {
      const iid = `${cid(a)}:${a.kind}`
      const prior = intents[iid]
      // A prior intent younger than the repeat window is this same delivery,
      // interrupted before its state was saved: reuse its time.
      if (prior && now - Date.parse(prior) < REPEAT_MS) a.at = prior
      else await opts.store.intents.save(iid, a.at)
    }
    let ok = false
    const failed: string[] = []
    for (const s of opts.sinks) {
      try {
        await s.deliver(a)
        ok = true
      } catch (e) {
        opts.onSinkError?.(s.id, e)
        failed.push(s.id)
      }
    }
    if (!ok && opts.sinks.length > 0) continue
    const id = cid(a)
    if (a.kind === "firing") {
      next[id] = failed.length
        ? { last_sent: now, pending: { at: a.at, sinks: failed } }
        : { last_sent: now }
      fired.push(a)
    } else {
      delete next[id]
      recovered.push(a)
    }
  }
  await opts.store.save(next)
  return { fired, recovered, suppressed, retried }
}
