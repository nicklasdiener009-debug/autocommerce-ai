import { invalid } from "../rules/amounts"
import { MEASUREMENT_TIME_ZONE } from "../types"

/**
 * Calendar days in `Europe/Amsterdam` (contract 8.1): a period of days
 * becomes a half-open range of instants. Pure; no clock is read.
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: MEASUREMENT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

function local(t: number) {
  const p: Record<string, string> = {}
  for (const x of parts.formatToParts(new Date(t))) p[x.type] = x.value
  return p
}

/** Offset of Amsterdam from UTC at instant `t`, in milliseconds. */
function offsetMs(t: number): number {
  const p = local(t)
  const wall = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  )
  return wall - Math.floor(t / 1000) * 1000
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isDay(v: unknown): v is string {
  const m = typeof v === "string" ? DAY.exec(v) : null
  if (!m) return false
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return t.toISOString().slice(0, 10) === v
}

/** The first instant of an Amsterdam calendar day. */
export function dayStart(day: string): Date {
  if (!isDay(day)) throw invalid("day must be YYYY-MM-DD")
  const [y, m, d] = day.split("-").map(Number)
  const wall = Date.UTC(y, m - 1, d)
  // Midnight never falls in a DST gap in this zone; two steps settle the offset.
  const first = wall - offsetMs(wall)
  return new Date(wall - offsetMs(first))
}

/** The calendar day after `day`. */
export function nextDay(day: string): string {
  if (!isDay(day)) throw invalid("day must be YYYY-MM-DD")
  const [y, m, d] = day.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
}

/** The Amsterdam calendar day of an instant. */
export function dayOf(t: Date | string): string {
  const ms = new Date(t).getTime()
  if (Number.isNaN(ms)) throw invalid("not a time")
  const p = local(ms)
  return `${p.year}-${p.month}-${p.day}`
}

/** `[start, end)`: from the start of `from` to the start of the day after `to`. */
export function periodRange(
  from: string,
  to: string
): { start: Date; end: Date } {
  return { start: dayStart(from), end: dayStart(nextDay(to)) }
}

/** Whole days from `from` to `to`, both counted. */
export function daysBetween(from: string, to: string): number {
  return (
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000
    ) + 1
  )
}
