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

export type AlertState = Record<string, { last_sent: number }>

export interface AlertStateStore {
  load(): Promise<AlertState>
  save(state: AlertState): Promise<void>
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
  let suppressed = 0
  for (const [id, c] of current) {
    const prev = state[id]
    if (!prev || now - prev.last_sent >= REPEAT_MS)
      toSend.push({ ...c, kind: "firing", at: iso })
    else suppressed++
  }
  const next: AlertState = { ...state }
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

  const fired: Alert[] = []
  const recovered: Alert[] = []
  for (const a of toSend) {
    let ok = false
    for (const s of opts.sinks) {
      try {
        await s.deliver(a)
        ok = true
      } catch (e) {
        opts.onSinkError?.(s.id, e)
      }
    }
    if (!ok && opts.sinks.length > 0) continue
    const id = cid(a)
    if (a.kind === "firing") {
      next[id] = { last_sent: now }
      fired.push(a)
    } else {
      delete next[id]
      recovered.push(a)
    }
  }
  await opts.store.save(next)
  return { fired, recovered, suppressed }
}
