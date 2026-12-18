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
