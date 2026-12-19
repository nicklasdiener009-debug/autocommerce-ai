import { INJECTION_SIGNALS } from "./ac-requests"

/** Age of a waiting case as "45m", "3h 5m" or "2d 4h". */
export function waitingLabel(minutes: number): string {
  const m = Math.max(0, Math.floor(Number.isFinite(minutes) ? minutes : 0))
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

/** True when the customer text shows signs of steering the system (shown as untrusted). */
export function hasInjectionMarkers(
  signals: readonly string[] | null | undefined,
  hiddenTextRemoved = false
): boolean {
  return (
    hiddenTextRemoved ||
    (signals ?? []).some((s) =>
      (INJECTION_SIGNALS as readonly string[]).includes(s)
    )
  )
}

/** A hand-written reply is sendable to the check only when it has text. */
export const canCheck = (text: string): boolean => text.trim().length > 0

export const CASE_PAGE_SIZE = 25

/** Paging window of the case list: 1-based first/last shown row and whether prev/next exist. */
export function pageWindow(
  offset: number,
  size: number,
  count: number
): { from: number; to: number; hasPrev: boolean; hasNext: boolean } {
  const o = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0))
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  if (n === 0) return { from: 0, to: 0, hasPrev: false, hasNext: false }
  return {
    from: Math.min(o + 1, n),
    to: Math.min(o + size, n),
    hasPrev: o > 0,
    hasNext: o + size < n,
  }
}
