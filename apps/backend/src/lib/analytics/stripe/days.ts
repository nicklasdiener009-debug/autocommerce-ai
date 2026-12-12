import { MEASUREMENT_TIME_ZONE } from "../types"

/** Calendar days in `Europe/Amsterdam` (contract 8.1). Pure. */

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: MEASUREMENT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

export const DAY_MS = 24 * 60 * 60 * 1000

/** The Amsterdam calendar day (`YYYY-MM-DD`) of an instant. */
export function amsterdamDay(t: Date): string {
  const p: Record<string, string> = {}
  for (const x of parts.formatToParts(t)) p[x.type] = x.value
  return `${p.year}-${p.month}-${p.day}`
}

/** The calendar day before `day` (`YYYY-MM-DD`). */
export function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS)
    .toISOString()
    .slice(0, 10)
}
